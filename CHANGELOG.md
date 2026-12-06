# 变更日志

本文档记录基于 Claude Code `2.1.88` 恢复源码之后的本地变更。

记录规则：

- 版本汇总条目（含未发布版本）的标题固定为 `## YYYY-MM-DD - vX.Y.Z - 标题`，按版本号从新到旧排列。
- 尚未归入版本的未发布条目标题固定为 `## YYYY-MM-DD - 标题`，不得在标题中包含版本号。
- 版本汇总条目依次包含 `版本状态`、`关联提交`、`变更内容`、`测试覆盖` 四个三级章节，每个章节至少包含一个顶层 `- ` 条目。
- `变更内容` 可以使用 `####` 分组，但每条用户可见 release note 必须单独占一行并以顶层 `- ` 开头。
- 版本汇总条目可以覆盖上一版本 tag 之后的全部提交，未发布版本必须明确标注状态；已归入同一未发布版本的增量统一补入该条目，具体实验细节存入专项文档。
- `## 2.1.88 base` 是唯一基线条目，固定放在文件末尾，不作为 release note。
- `bun run check:changelog` 是格式规范的可执行门禁；发布时还会校验 tag 版本与最新发布条目一致。

## 2026-12-06 - 修复 Mods 重绘取消误销毁活跃 Client 与多进程并发初始化配置误报缺失告警

### 变更内容

#### 修复

- 修复 `src/services/mods/ui.ts` 中 `site.update()` 在已发布绘制的基础上遭遇重绘取消（`ui.render: superseded`）或未发布回滚时，错误销毁并清空全部既有活跃 `Client` 实例导致 `ModsAbovePrompt` 折叠/展开竞态抛出 `Client instance is stale` 且丢失 Worker 状态的问题：回滚仅销毁本次未发布绘制新建的 Client 句柄，完整保留上一已发布绘制的活跃句柄，并在 `paint()` 成功提交后不再触发后置回滚。
- 修复 `src/utils/config.ts` 中 `getConfig()` 在多进程并发初始化 `~/.claude.json` 时，因首次 `ENOENT` 读取与 `findMostRecentBackup()` 之间其他进程已完成首次写入与备份而误向 `stderr` 输出 `Claude configuration file not found` / `A backup file exists` 的竞态：检测到备份文件时先重读一次主配置文件，仅在主文件确实仍不存在时输出恢复提示。

### 测试覆盖

- 在 `src/services/mods/uiRenderLifetime292.test.ts` 新增确定性回归用例覆盖 `syncClients()` 期间被 `ui.render: superseded` 抢占时保留既有活跃 Client 并清理未发布临时 Client，并对 `src/components/ModsAbovePrompt.band289.test.tsx` 完成 15 次连续压测全部通过。
- 新增 `src/utils/configBackupWarningRace.test.ts` 覆盖并发创建配置与真实缺失配置两条分支，并对 `src/utils/configConcurrentWrite.test.ts` 完成 10 次连续压测全部通过。

## 2026-12-06 - 修复 Google Gemini provider 交互命令、登出隔离、队友透传与 SSH 隧道对齐问题（#1712）

### 变更内容

#### 修复

- 修复 Gemini 模式下 `/login` 与 `/logout` 命令被 `isUsing3PServices()` 隐藏的问题（`src/commands.ts`），并在 `clearCommandMemoizationCaches()` 中同步清理 `COMMANDS` / `builtInCommandNames` 缓存，使提供商环境变量切换后内置命令列表即时生效（#1712）。
- 修复 `/logout` 与 `claude auth logout` 在 Gemini/OpenAI 模式下误清空 Anthropic 凭据且未删除 `~/.gemini/auth.json` 或 `~/.codex/auth.json` 的问题（`src/commands/logout/logout.tsx`、`src/cli/handlers/auth.ts`）：按当前 provider 定向移除对应认证文件、清理 Gemini/OpenAI 认证缓存并输出对应账号提示（#1712）。
- 修复 Agent Teams tmux 队友未继承 Gemini 配置的问题：在 `src/utils/swarm/spawnUtils.ts` 的 `TEAMMATE_ENV_VARS` 中补充透传 `CLAUDE_CODE_USE_GEMINI` 与 `GEMINI_BASE_URL`（不通过 shell 命令透传 `GEMINI_API_KEY`）（#1712）。
- 修复 Gemini 模式下启动欢迎横幅（`src/utils/logoV2Utils.ts`）错误展示缓存的 Claude 订阅名称的问题，改为显示 `Google Gemini`（#1712）。
- 补齐 SSH 远端/本地隧道与测试隔离的 Gemini 环境变量清理：在 `src/utils/managedEnv.ts` 的 `withoutSSHTunnelVars` 中过滤 `GEMINI_API_KEY` 与 `GEMINI_BASE_URL`，在 `src/ssh/createSSHSession.ts` 中显式 `-u GEMINI_API_KEY` / `-u GEMINI_BASE_URL` 并设置 `CLAUDE_CODE_USE_GEMINI=0`，并在 `src/services/mods/fixtures/firstPartyModel.ts` 中清理并恢复 `CLAUDE_CODE_USE_GEMINI`（#1712）。

### 测试覆盖

- 新增 `src/utils/geminiProviderParity.test.ts` 并扩展 `src/utils/managedEnv.test.ts` 与 `src/ssh/createSSHSession.test.ts`，覆盖 Gemini 模式下 `/login` / `/logout` 注册、Gemini/OpenAI 定向登出与凭据隔离、tmux 队友环境变量透传、欢迎横幅 `Google Gemini` 展示、`withFirstPartyModel` 清理恢复，以及 SSH 隧道与托管路由环境变量隔离（#1712）。

## 2026-12-06 - Web 与桌面应用支持 Google Gemini Mode（API key 模式）

### 变更内容

#### 新增

- 为 `claude web` 与 Electron 桌面应用补齐 Google Gemini provider 支持（API key 模式）：在账号菜单、登录门禁与 API Key 弹窗中新增 **Gemini API key** 选项与默认地址 `https://generativelanguage.googleapis.com`，后端 `src/web/account.ts` / `src/web/accountBackend.ts` 接入 `CLAUDE_CODE_USE_GEMINI`、`GEMINI_API_KEY`、`GEMINI_BASE_URL` 与 `~/.gemini/auth.json` 的读取、保存、切换、删除与登出（OAuth 接口仍仅允许 `anthropic` / `openai`）。
- 防护配置文件写入 Gemini 时的状态识别与切换异常：`status()` 正确识别 `CLAUDE_CODE_USE_GEMINI=1` 且对损坏的 `~/.gemini/auth.json` 安全降级；切换至其他 provider 时自动清理 `userSettings.env` 中的旧 `CLAUDE_CODE_USE_GEMINI` / `CLAUDE_CODE_USE_OPENAI` 标志；修复 `web/src/App.tsx` 跨 provider 恢复会话时的模型继承判断，并在右侧 Status 面板显示 `Google Gemini`。

### 测试覆盖

- 扩展 `src/web/account.test.ts` 与 `web/src/components/SidePanel.test.ts`，覆盖 Gemini API key 的 `POST`/`DELETE`、OAuth 拒绝（400）、`localAccountBackend` 状态识别、损坏 `~/.gemini/auth.json` 容错、自定义/重置 Base URL、清理 `userSettings.env` 标志、登出清理与 Status 面板展示；同步验证 `bun run build:web`、`tsc --noEmit`、`eslint` 与 `bun run check:changelog`。

## 2026-12-06 - 新增 Google Gemini provider 与 API key 交互配置支持（#1712）

### 变更内容

#### 新增

- 新增 Google Gemini provider 支持（`CLAUDE_CODE_USE_GEMINI=1`）：当未配置 `GEMINI_API_KEY` 时，交互启动自动弹出 `GeminiAuthFlow` 引导配置 `GEMINI_API_KEY`（掩码输入）与 `GEMINI_BASE_URL`（默认 Google 官方接口 `https://generativelanguage.googleapis.com`，可自定义代理网关），保存至 `~/.gemini/auth.json`（权限 `0600`），并支持通过 `/login` 重新配置（#1712）。
- 新增原生 Gemini REST/SSE 兼容客户端 `src/services/api/gemini-compat.ts`：对接 `v1beta/models/{model}:streamGenerateContent?alt=sse` 与 `:countTokens`（通过 `x-goog-api-key` 请求头鉴权），实现 JSON Schema 递归清洗、系统提示与多轮消息转换、工具调用与多模态返回、`thoughtSignature` 跨轮次保留与凭据切换清理、按代数隔离的 `thinkingLevel`（Gemini 3/4，Pro 最低 `LOW`）/ `thinkingBudget`（Gemini 2.5，Pro 最低 `128`）思考配置、Structured Outputs（`output_config.format` → `responseMimeType` + `responseSchema`）、Google Search grounding，以及原生 URL Context（`{ urlContext: {} }` 与 `urlContextMetadata` 解析，并接入 `WebFetchTool` 自动回退与 `GEMINI_USE_URL_CONTEXT=1` 优先模式）（#1712）。
- 补齐 Gemini Auto Mode 与结构化输出门禁：在 `betas.ts` 显式启用 Gemini Structured Outputs 与 Gemini 2.5+ Auto Mode，并在 `yoloClassifier.ts` 为无法完全关闭 thinking 的 Gemini Pro 模型预留 2048 token 输出 headroom，避免 Stage 1 安全分类器因思考 token 耗尽返回空正文（#1712）。
- 优化 Gemini 缓存与用量统计：默认在 Gemini 下关闭延迟工具搜索以保持 `tools` 前缀静态、剥离易变 `x-anthropic-billing-header`、输出 wire prefix 调试诊断日志，按非重复口径映射 `cachedContentTokenCount` 与 `thoughtsTokenCount`，并支持 Gemini 2.5/3 可选显式缓存（`CLAUDE_CODE_GEMINI_EXPLICIT_CACHE=1` + `CLAUDE_CODE_GEMINI_CACHE_TTL`）（#1712）。
- 补齐 Gemini provider 全链路对齐：新增 `GET /models` 动态模型发现（`src/utils/model/geminiModelOptions.ts`）与内置目录回退、默认模型别名（`opus`→`gemini-4-carbon`、`sonnet`→`gemini-4-neon`、`haiku`→`gemini-4-hydrogen`）、独立设置项 `geminiModel`、1M 上下文窗口、Gemini 4/3/2.5 缓存折扣价格表，以及 `/status`、`/model`、`/effort` 与 SDK schema 支持（#1712）。

#### 文档

- 新增三语功能文档 `docs/features/gemini-provider.md` 并在 `docs/features/README.md` 三语索引中链接（#1712）。

### 测试覆盖

- 新增 `src/services/api/gemini-compat.test.ts`、`src/services/gemini-auth/storage.test.ts`、`src/utils/model/geminiModelOptions.test.ts` 并扩展 `src/utils/status.apiProvider.test.ts`，覆盖 URL 归一化、Schema 清洗、消息与工具转换、`thoughtSignature` 往返与清理、`thinkingConfig`（含 Pro 最低档位约束）、Structured Outputs、URL Context 元数据解析、Auto Mode 门禁、缓存用量与可选显式缓存、SSE 流与错误重试、凭据优先级与 `0600` 权限、模型发现、上下文窗口、价格计算与 `/status` 输出（#1712）。

## 2026-12-05 - Mods 公开契约升级与运行时暗病修复（#1408）

### 变更内容

#### 变更

- 将 Mods 作者声明生成器 `src/services/mods/declarations.ts` 切换至官方 2.1.329 声明基线（`assets/mods-2.1.329.d.ts.txt`，686 主模块导出、53 testing 导出、78 `claude-code/shader` 类型导出），并同步 `src/services/mods/coreCalls.ts` 中的 `OFFICIAL_CORE_CALLS` 至全量 94 个公开方法（#1408）。
- 补齐 4 处 2.1.329 公开契约对应的本地运行时能力：`$.fs.read` 支持省略 `as`（默认 `'text'`）及 `offset`/`length` 字节切片；`AbovePrompt` 传入 `props.isCollapsed`；`$.ui.invalidate('tool.list')` 支持清空实时快照的 `tool.offer` 缓存；`$.ui.copy` 在远端客户端未应答时返回 `{ isCopied: false, reason: 'unanswered' }`（#1408）。
- `Backdrop` 渲染校验（`src/services/mods/theme.ts` `validateBackdropTree`）放行被动 `Svg` 节点，继续拒绝 `isInteractive: true` 及脚本等主动内容，并在 `runtime.ts` `validateResult` 中同步校验 `Backdrop`（#1408）。

#### 修复

- 修复 `AbortSignal.timeout()` 在 Mod Worker 中直接创建未托管宿主机 `setTimeout` 的泄漏问题：纳入环境生命周期管理并在插件卸载/销毁时取消（#1408）。
- 修复未显式 `ui_attach` 直接发起 `ui_render(component: 'Theme')` 时漏带 `draws: ['Theme']` 且重复调用 `attach` 的问题，同时保留已连接客户端显式设置的 `draws: []`，并修正 `Theme`/`Backdrop` 失效通知在远端绘制缓存中的键名归一化（#1408）。
- 修复 `workerDied()` 崩溃恢复时漏调 `clients.invalidatePlugin`、漏清理 `clientOwners` 以及在 0 个插件存活时残留 `drawings` 不触发重绘的问题（#1408）。
- 修复 `observeSpawn()` 在子任务未成功注册进 `services.tasks()` 时即使原插件已卸载仍空转轮询 10 分钟占满并发槽的问题（#1408）。
- 修复 `ui_render` 异步渲染期间遇到 `ui_detach` 时静默吞掉响应导致调用方挂死的问题，改为返回 `ui_render: client detached` 错误回执（#1408）。
- 为 `src/services/mods/testing/runner.integration.test.ts` 中拉起真实子进程的 3 组集成测试补齐 15000ms 用例超时，避免本地裸跑 `bun test` 误报超时（#1408）。

### 测试覆盖

- 更新并新增 2.1.329 声明/契约、字节切片 `fs.read`、`AbovePrompt` `isCollapsed`、`ui.invalidate('tool.list')`、`ui.copy` `unanswered`、`Backdrop` 被动 `Svg` 与 5+1 项运行时/测试暗病回归测试，全量通过 `bun run check:changed`（`eslint`、`tsc --noEmit` 与相关单测）（#1408）。

## 2026-12-05 - 移除内置 anthropic-plugin-directory 并记录本 fork 有意差异（#1674）

### 变更内容

#### 移除

- 回退 PR #1708 中引入的内置 `anthropic-plugin-directory`（`Built in (Anthropic Directory)`）逻辑，删除 `src/utils/plugins/pluginDirectory.ts`、`src/utils/plugins/pluginDirectory.test.ts` 并恢复 `src/cli/handlers/plugins.ts`、`src/services/plugins/pluginOperations.ts`、`src/utils/plugins/pluginLoader.ts`、`src/utils/plugins/marketplaceHelpers.ts`、`src/utils/plugins/schemas.ts` 在该项上的行为：未配置外部 marketplace 时 `claude plugin marketplace list` 恢复输出 `No marketplaces configured`，也不默认在列表首位展示无法访问的官方第一方在线目录（#1674）。

#### 文档

- 在 `docs/features/plugins-marketplace.md` 的简体中文、英文与繁体中文三语引言及「已知问题」章节记录本 fork 有意不内置官方 `anthropic-plugin-directory` 的设计决策（#1674）。

### 测试覆盖

- 恢复 `src/cli/handlers/plugins.list.test.ts`、`src/cli/handlers/plugins.marketplaceRef.test.ts`、`src/cli/handlers/plugins.issues.e2e.test.ts`、`src/utils/plugins/marketplaceManager.passwordedGit.test.ts` 至不含内置 `anthropic-plugin-directory` 的预期并通过相关插件单测（#1674）。

## 2026-12-05 - command 插件策略锁定回退与上下文消息形态文档说明（#1668、#1680）

### 变更内容

#### 修复

- 对齐托管策略下的 command 来源插件锁定判断与 `--json` 错误码：`isMarketplaceCommandLockdown()` 在未显式配置 `disableCommandPluginSources` 时补充回退至 `policy.disableAllHooks === true`，并在 `installFromCommand()` 拒绝时携带 `failureCode: "command_source_inactive"`，与 `updatePluginOp` 保持一致（#1668）。

#### 文档

- 在 `docs/features/mods.md` 的简体中文、英文与繁体中文三语章节中补充说明后台任务通知、`# Environment` 与延迟工具列表保留 `role: "user"` `<system-reminder>` 形态的原因：兼容经由 Bedrock、Vertex 与第三方 API 网关的请求路径，并避免会话恢复重序列化带来额外的 prompt cache 未命中（#1680）。

### 测试覆盖

- 更新 `src/services/plugins/pluginOperations.commandSource.test.ts` 与 `src/services/plugins/pluginCliCommands.json.test.ts`，覆盖 `disableAllHooks: true` 锁定、`disableCommandPluginSources: false` 解除覆盖，以及 `command_source_inactive` JSON/stderr 输出（#1668）。

## 2026-12-05 - plugin CLI 退出行为与结构化 JSON 输出对齐（#1691、#1694）

### 变更内容

#### 新增

- 为 `claude plugin uninstall`、`claude plugin enable`、`claude plugin disable`（含 `--all`）新增 `--json` 输出支持；禁止 `--json` 与 `--prune` 混用并输出 `--json cannot be used with --prune`；对齐缺失/冲突依赖（`dependency_missing`、`dependency_disabled`、`required_by_dependents` 与 `disableFirst`）、作用域不匹配（`installedScope`、`enabled_at_project_scope`）、幂等状态（`already_in_goal_state`）、名称歧义（`ambiguous_marketplace`）及 `plugin install --json` 已安装版本的 `installedVersion`/`availableVersion` 字段（#1694）。

#### 修复

- 对齐官方 2.1.337 的 `command` 来源安装/更新拒绝行为：在显示 `Installing plugin "..."...` 进度前先展示命令说明与确认提示，未确认/拒绝时通过 `PluginRefusalError` 直接向 stderr 输出精确拒绝文案（不再附带 `✘ Failed to install/update plugin ...:` 前缀），并在 `--json` 与测试中同步该结构化错误（#1691）。

### 测试覆盖

- 更新 `src/utils/plugins/commandSource.test.ts` 与 `src/services/plugins/pluginCliCommands.json.test.ts`：覆盖 `unreviewedCommandSourceMessage`、`changedCommandSourceMessage`、预确认提示顺序、`install --json` 已安装版本字段，以及 `uninstall`/`enable`/`disable`/`disable --all --json` 全量成功与失败结构化字段（#1691、#1694）。
- 更新 `src/services/plugins/pluginOperations.dependencies.test.ts`：覆盖依赖缺失（`dependency_missing`）、依赖冲突（`required_by_dependents`、`disableFirst`）结构化字段对齐（#1694）。

## 2026-12-05 - marketplace 声明保护、密码 SSH/scp 来源过滤、@ref 显示与 command 来源记录和链接约束

### 变更内容

#### 修复

- `claude plugin marketplace add` 与 `/plugin` 界面添加 marketplace 时检查 `policySettings` 与 `userSettings` 的 `extraKnownMarketplaces` 声明，拒绝把已声明的远端 marketplace 改指向不同远端源，且克隆阶段使用临时目录避免失败或拒绝前破坏现有缓存；`saveMarketplaceToSettings` 递归清理被替换来源的残留字段，`getTrustedExtraKnownMarketplaces` 按同目标合并且跨源替换时整对象覆盖，并为 marketplace 名称读取补全 `Object.hasOwn` 防护（#1672）。
- 过滤和拒绝内嵌密码的 SSH/scp git marketplace URL（包括 `ssh://`、`git+ssh://`、`ssh+git://` 以及 `user:pass@host:path`），覆盖配置读取、插件加载、缓存只读查询、seed 注册与 `extraKnownMarketplaces` / `getDeclaredMarketplaces`，同时保留合法的 `user@host:path`、仓库路径中的 `@` 与已有 `known_marketplaces.json` 条目（#1685）。
- `claude plugin marketplace list` 在配置了 `ref` 时为 `GitHub` 与 `Git` 来源附加 `@<ref>`（`Git` 来源同步保留 URL 凭据与查询参数脱敏），`--json` 字段结构保持不变（#1684）。
- `command` 来源插件记录 12 位十六进制 `contentVersion`（有基础版本时追加 `-<digest>`，无基础版本时直接使用 `<digest>`）与规范化后的 `sourceProducerPath`；更新时依据 `contentVersion` 和迁移逻辑检测 producer 变更或移动；`mode: "link"` 支持 ZIP 缓存安全物化 staging；安装失败时在设置中显式保留 `enabledPlugins: {}`（#1693）。
- `command` 来源 `mode: "link"` 在创建链接目标目录前校验全部顶层条目（忽略 `.git`）：顶层指向自身或目录外（`self-link` / 外部路径）以 `PluginRefusalError` 拒绝；顶层断链报错拒绝；允许顶层内部链接与子目录内嵌套外部链接，行为与官方 2.1.337 一致（#1693）。
- 修复插件路径校验在大小写不敏感文件系统（macOS）上的用例失败，以及 `pluginLoader.pluginUrl` 用例间设置 mock 泄露问题（#1675）。

#### 变更

- 新增并更新云端代理工作区初始化与环境校验脚本配置，便于自动化环境准备（#1701）。

### 测试覆盖

- 新增 `src/utils/plugins/marketplaceManager.declarationRefusal.test.ts`（18 用例）：声明拒绝矩阵、托管策略覆盖、缓存安全、`buildReplacementPatch` 与 `Object.prototype` 名称防护（#1672）。
- 新增 `src/utils/plugins/marketplaceManager.passwordedGit.test.ts`（20 用例）：密码 SSH/scp git URL 过滤、合法写法保留、与 `#1672`/`#1684`/`#1673` 组合场景（#1685）。
- 新增 `src/cli/handlers/plugins.marketplaceRef.test.ts`（7 用例）：`GitHub` 与 `Git` 来源 `@ref` 显示与 `--json` 保持原结构（#1684）。
- 新增 `src/utils/plugins/commandSource.record.test.ts` 与扩展 `src/services/plugins/pluginOperations.commandSource.test.ts`（含 `mode: "link"` 顶层符号链接越界/断链拒绝、目录与 ZIP 缓存生命周期 18+6 用例、托管锁定与版本计算）（#1693）。
- 新增 `src/cli/handlers/plugins.issues.e2e.test.ts`（70 用例）：覆盖 `#1672`、`#1684`、`#1685`、`#1693` 的端到端功能、边界与跨特性组合测试。
- 更新 `src/utils/plugins/validatePlugin.test.ts`、`src/utils/plugins/pluginLoader.pluginUrl.test.ts`（#1675）。

## 2026-12-04 - Web 语言包拆开重复的 openFolder 键

### 变更内容

#### 修复

- Web 界面语言包里 `openFolder` 被定义了两次，解析时后者覆盖前者，开始页「打开文件夹…」实际显示成带路径的「在文件管理器中打开：{path}」。带路径的那条文案改用新键 `openInFileManager`，三种语言同步，会话工作目录按钮的提示改用新键（#1699）。

### 测试覆盖

- `web/src/protocol.test.ts`：逐对象扫描三种语言包原文，任一对象出现重复键即失败；重复的 `openFolder` 曾使该测试失败（#1699）。

## 2026-12-03 - plugin install/update 新增 --json 与 --accept-command，command 来源遵守托管锁定

### 变更内容

#### 新增

- `claude plugin install` 和 `claude plugin update` 新增 `--json`：在 stdout 输出一行结果（`command`、`outcome`、`failureCode` 等字段），退出码不变；不再打印 `Installing plugin…` 和 `Checking for updates…` 进度行，失败时错误信息仍写到 stderr。设置了 `CLAUDE_CODE_RESULT_NONCE` 时原样写回结果行，并从环境中移除，后续运行的命令读不到（#1668）。
- 因 headersHelper 或 command 来源的命令未被接受而失败时，结果行带 `shownCommand`（命令、插件、marketplace 目录版本和 `sha256`）；新增 `--accept-command <sha256>`，只接受这个 sha256 对应的那一条命令，命令或 marketplace 目录变了就不再匹配，会重新显示命令并拒绝（#1668）。

#### 修复

- 托管设置 `disableCommandPluginSources`（未设置时沿用 `allowManagedHooksOnly`）现在也约束 command 来源插件：安装和更新直接拒绝且不运行命令，已安装的插件不再加载，启用中的插件报告原因（#1668）。
- 非交互终端下 `plugin install` 拒绝 headersHelper 时，`Aborted — the command was not run.` 改为写到 stdout，与官方一致；判断是否为终端改为同时检查 stdin 和 stdout（#1668）。
- 对齐官方 2.1.337 的 `command` 来源 PTY 交互确认提示为 `Run this command now? [y/N] `；交互中输入 `n` 拒绝时，`install`（普通与 `--json`）在 stdout 输出 `Aborted.`（`failureCode: "command_source_declined"`），`update`（普通与 `--json`）在 stderr 输出 `Aborted — the command was not run.` 且 `--json` 省略 `pluginId`（`failureCode: "command_source_refused"`）（#1668）。

### 测试覆盖

- 新增 `src/services/plugins/pluginJsonResult.test.ts`：shownCommand 的 sha256 和目录版本与官方实测值一致、`--accept-command` 忽略大小写和首尾空白、shownCommand 仅在命令被拒时保留、nonce 只读一次、隐藏字符转义（#1668）。
- 新增 `src/services/plugins/pluginCliCommands.json.test.ts` 与 `src/services/plugins/pluginCliCommands.commandConfirm.test.ts`：install/update 在 headersHelper 未确认、`--accept-command`、非终端与 PTY 输入 `n` 拒绝时的提示词、stdout、stderr 和退出码（#1668）。
- `src/services/plugins/pluginOperations.commandSource.test.ts` 新增托管锁定下安装、更新被拒且不询问，以及已安装插件不加载的用例（#1668）。

## 2026-12-03 - plugin update/cache：directory 插件说明行、依赖记录顺序、.in_use 在用标记对齐官方

### 变更内容

#### 变更

- `claude plugin update` 更新从 directory marketplace 原地读取的插件且没有新版本时，先输出一行 `<name> is read from its folder, <路径>: nothing to update. Edits there take effect at the next session start or /reload-plugins.`，与官方 2.1.332 相同；实际升级了版本时不输出（#1652）。
- 带依赖的安装先登记根插件，再按“依赖方在前、被依赖方在后”的顺序登记依赖：`installed_plugins.json`、安装提示 `(+ N dependencies: …)` 和 `marketplace remove` 的 “Also uninstalled” 列表都按这个顺序；settings 里 `enabledPlugins` 的顺序不变（#1652）。

#### 修复

- 插件缓存加入官方的 `.in_use` 在用标记：会话加载已启用、来自版本缓存的插件，以及发布新的缓存版本时，写入 `<版本目录>/.in_use/<pid>`（内容 `{"pid","procStart"}`），进程退出时删除文件、保留目录；过期孤立版本的回收会跳过仍有存活进程标记的版本，进程已退出或 pid 被复用的标记视为过期并删除。另一个会话更新或卸载插件后，14 天回收不再删掉正在运行的会话所用的版本（#1652）。

### 测试覆盖

- 新增 `src/services/plugins/pluginCliCommands.update.test.ts`：无更新时输出原地读取说明行，marketplace 条目版本变了但 plugin.json 未变仍输出，plugin.json 升级后不输出（#1652）。
- 更新 `src/services/plugins/pluginOperations.dependencies.test.ts`：r → [x, y]、x → [z] 的安装提示、`installed_plugins.json` 顺序、settings 顺序和 `marketplace remove` 返回的卸载顺序（#1652）。
- 新增 `src/utils/plugins/pluginInUseMarkers.test.ts`，更新 `src/utils/plugins/cacheUtils.gc.test.ts`、`src/utils/plugins/pluginInstallationHelpers.install.test.ts`：标记的路径范围、内容、`process.exit` 时删除、软链接版本不标记、过期与空标记的判定，以及回收保留有存活标记的版本、删除标记过期或无标记的版本（#1652）。

## 2026-12-03 - plugin marketplace add：同名 marketplace 换来源时提示原来源和撤销方法（对齐官方版本）

### 变更内容

#### 修复

- `claude plugin marketplace add` 以及交互式 REPL `/plugin marketplace add` 用已添加的 marketplace 名字、不同来源再次添加时，成功行（REPL 为 `Added marketplace: <name>`）后增加两行：`Marketplace '<name>' was already added from <原来源> and now points at <新来源>.`，以及撤销方法。原来源是本地目录或文件时提示 `To undo, add the previous source again.`；原来源是 GitHub、git 或 URL 时提示先从本次写入的 settings 文件（如 `.claude/settings.json`、`~/.claude/settings.json`）的 `extraKnownMarketplaces` 删除该名字再加回原来源。来源不变（`already on disk`）时不提示，文案与官方 2.1.337 一致（#1648）。

### 测试覆盖

- `src/utils/plugins/marketplaceManager.repoint.test.ts`：`addMarketplaceSource` 在同名换源时返回原来源、新名字和来源不变时不返回；两种撤销提示、project / local settings 路径、其他来源不带撤销提示、显示文本相同时的通用文案（#1648）。

## 2026-12-03 - git marketplace 更新改为重新克隆并替换旧克隆

### 变更内容

#### 修复

- `claude plugin marketplace update` 更新 git 来源的 marketplace 时与官方 2.1.332 一致：先用 `git ls-remote` 比较本地 HEAD 与远端；一致时不动本地克隆，有新提交、强推、sparse 路径变化或本地克隆损坏时克隆到暂存目录再替换旧克隆，并依次显示 `Cloning repository (timeout: 120s): <url>`、`Replacing the existing marketplace clone…`、`Clone complete, validating marketplace…`；不再在旧克隆上 `git pull`（#1649）。
- 克隆失败时保留原有克隆，marketplace 仍可继续使用；设置 `CLAUDE_CODE_PLUGIN_KEEP_MARKETPLACE_ON_FAILURE` 时，远端不可达且旧克隆仍有 `marketplace.json` 则直接保留旧克隆（#1649）。
- 更新后 `marketplace.json` 无效时，删除提示改为不带引号的 `claude plugin marketplace remove <名称>`（名称无法安全粘贴时提示改用 /plugin 或编辑 `known_marketplaces.json`），并追加 `Details: the repository does have a marketplace.json, but it isn't a valid marketplace file: ...` 说明具体解析错误；文件缺失时不显示 `Details`（#1649）。
- `installLocation` 被改成另一个已注册 marketplace 的目录时，更新直接报 `it belongs to the registered marketplace '<名称>'` 并提示 `` Run `claude plugin marketplace remove <名称>` and re-add it. ``，不再重新克隆而覆盖那个 marketplace 的克隆（#1649）。

### 测试覆盖

- 新增 `src/utils/plugins/marketplaceManager.updateReclone.test.ts`：远端无变化时不重新克隆、新提交和强推后替换为全新克隆及进度文字、缺少 `.git` 的克隆被替换、远端不可达时保留旧克隆且不留暂存目录、无效 `marketplace.json` 的完整错误文字、`installLocation` 指向另一个 marketplace 时拒绝且不覆盖其克隆、`ls-remote` 探测的 stale / unreachable 结果（#1649）。

## 2026-12-03 - marketplace installLocation 损坏时的删除提示对齐官方

### 变更内容

#### 修复

- `claude plugin marketplace update` 发现 `installLocation` 不在 marketplace 缓存目录内时，提示改为与官方 2.1.332 一致的 `` Run `claude plugin marketplace remove <名称>` and re-add it. ``（名称不带引号）；名称无法安全粘贴时改为 `Remove the entry and re-add it.`（#1681）。

### 测试覆盖

- 新增 `src/utils/plugins/marketplaceManager.corruptedLocation.test.ts`：可粘贴名称与不可粘贴名称两种提示的完整文字（#1681）。

## 2026-12-03 - marketplace 来源 URL 显示时隐藏凭据和查询参数

### 变更内容

#### 修复

- `claude plugin marketplace list`、`/plugin` 的 marketplace 列表、添加/更新失败提示中的 URL 和 git 来源不再原样显示：去掉 `user:password@`、`#fragment`，查询参数只保留 `ref`、`branch`、`tag`、`path`、`file`、`file_path`、`version`、`format` 且值为普通字符的项，其余显示为 `***`；userinfo 后路径或查询里还有 `@`、无法判断凭据边界时整体显示为 `[redacted URL]`。`ssh://git@host`、`git@host:path` 和 GitHub `owner/repo` 写法保持不变，与官方 2.1.332 一致（#1673）。
- 下载 marketplace 时的 `Downloading marketplace from …` 进度行和连接失败、超时、HTTP 错误提示只显示去掉凭据、查询和 fragment 的地址，git clone 进度行和调试日志同样去掉凭据与查询；`known_marketplaces.json`、settings 和 `list --json` 仍保存真实 URL，与官方一致（#1673）。

### 测试覆盖

- `src/utils/plugins/sourceUrlRedaction.test.ts`：userinfo、多个查询参数与白名单、编码后的 key、fragment、末尾 `/`、`[redacted URL]`、`ssh://` 与 scp 写法、GitHub 简写不变，以及只差凭据的两个来源格式化结果相同（#1648 换源提示据此显示 “from a different source”）（#1673）。

## 2026-12-03 - web 预览：关闭 PDF 时不再留下未处理的 pdf.js 错误

### 变更内容

#### 修复

- `claude web` 预览 PDF 时，在页面加载完之前关闭预览或切换到别的文件，不再在浏览器里留下 `Uncaught (in promise)`：文档关闭后仍在途中的取页请求、首页尺寸读取和关闭本身的失败都被忽略（#1670）。

### 测试覆盖

- `src/web/web.binary.test.ts` 的 `attaches files and previews documents by type` 在 PDF 翻页后立刻切到 RTF，原先偶发因 `pageerror` 失败；本修复不新增用例（#1670）。

## 2026-12-03 - claude rm 识别经过符号链接的 worktree 路径

### 变更内容

#### 修复

- `claude rm` 判断 worktree 是否仍被 git 登记时同时比较 `realpath` 解析后的路径，macOS 上 `/var` 下的 worktree 删除失败时重新给出 `--force-remove-worktree` 提示，不再误判为未登记（#1686）。

### 测试覆盖

- `src/cli/bg.test.ts`：现有 removeJob 用例在 macOS 上恢复通过，新增经符号链接记录 worktree 路径的情况（#1686）。

## 2026-12-03 - progress 单测还原 stdout spy

### 变更内容

#### 修复

- `src/cli/progress.test.ts` 在每个用例后还原 `process.stdout.write` 和 `console` 的 spy，同进程运行的 `bg.test.ts` 不再收到残留的 `Adding marketplace…` 输出（#1688）。

### 测试覆盖

- `bun test src/cli/progress.test.ts src/cli/bg.test.ts`：`respawn --all` 用例通过（#1688）。

## 2026-12-03 - 插件：支持 archive 来源（下载、sha256、headers 与 headersHelper）与托管策略（对齐官方版本）

### 变更内容

#### 新增

- marketplace 条目可以使用 `archive` 来源：只接受 https 地址，拒绝 localhost、云元数据地址、内网、回环和链路本地地址（包括嵌在 IPv6 里的 IPv4 地址）；最多跟随 5 次重定向且每次都重新检查；下载上限 256 MiB、超时 120 秒；校验 `sha256`；解压后只有一层目录时自动去掉这层目录。此前安装这类插件会报 `Source type "archive" is not supported`（#1624、#1629）。
- `archive` 条目可以写 `headers`，下载时一并发送；marketplace 自身的 `headers` 只发给同源地址；会影响路由或身份的请求头会被丢弃（#1629）。
- 插件没有声明版本时，用 archive `sha256` 的前 12 位十六进制作为版本。此前会缓存到 `unknown/`，之后 `plugin update` 总是提示已是最新（#1630）。
- `archive` 条目可以用 `headersHelper` 运行本地命令生成请求头。运行前先显示 `Fetching this plugin's archive sends helper-minted headers to <url>; the local command it runs (headersHelper) is: <cmd>`，需要 `-y` 或在 `Run this command now? [y/N]` 回答 `y`；非终端环境又没有 `-y` 时以退出码 1 结束，安装提示 `Aborted — the command was not run.`，更新提示 `Aborted — the headersHelper command was not confirmed, so it was not run.`。命令在配置目录下运行，超时 10 秒，输出必须是值为字符串的 JSON 对象。启动时的自动安装、依赖安装和 `/plugin` 界面都不会运行它（#1633）。
- 新增托管设置 `disableCommandPluginSources`，未设置时跟随 `allowManagedHooksOnly`；开启后只有托管 `extraKnownMarketplaces` 里列出的 marketplace 才能运行 `headersHelper`。远程托管设置同样生效，检查会等远程设置加载完成（#1641、#1644）。

#### 修复

- `claude plugin validate` 增加三项检查：`headersHelper` 没有配 `strict: false` 报错；`headersHelper` 没有配 `sha256` 给出警告；`headers` 里有影响路由的请求头给出警告（#1624）。
- `headersHelper` 含不可打印字符、连续 4 个及以上空格或超过 500 个字符时，加载时把该条目判为无效，提示 `This plugin's marketplace entry is invalid: headersHelper: …`（#1636）。
- 因策略拒绝安装时，直接打印拒绝原因，不再带 `✘ Failed to install plugin …:` 前缀（#1641）。

### 测试覆盖

- `src/utils/plugins/archiveInstall.test.ts`：archive 下载的地址与重定向检查、大小与超时上限、sha256 校验、目录剥离、headers 来源规则、无版本时的 sha256 版本号，以及托管策略下拒绝运行 `headersHelper`（#1629、#1630、#1633、#1641）。
- `src/utils/plugins/validatePlugin.test.ts`：`headersHelper`、`sha256`、路由请求头的三项校验，以及 `headersHelper` 字符与长度限制（#1624、#1636）。
- `src/services/plugins/pluginOperations.entryHelper.test.ts`：安装和更新前的 `headersHelper` 确认、`-y`、非终端环境的中止提示，以及远程托管设置加载后的检查（#1633、#1644）。

## 2026-12-03 - 插件命令输出与 marketplace 对齐官方：进度行、成功行、改名、更新作用域、skills 目录插件与 plugin init

### 变更内容

#### 新增

- `~/.claude/skills/*` 和 `./.claude/skills/*` 下的文件夹作为 `<name>@skills-dir` 插件加载，项目级目录需要先信任工作区；`claude plugin list` 新增 `Skills-directory plugins (.claude/skills/*):` 分组；与已有插件重名时不加载这份副本（#1562）。
- 新增 `claude plugin init <name>`（别名 `plugin new`）：`--with` 可选 `skills`、`agents`、`hooks`、`mcp`、`lsp`、`output-style`、`channel`；`--author`、`--author-email` 默认取 git 配置；`-f` 覆盖已有目录；托管策略可以禁用该命令（#1562）。

#### 修复

- 在终端里，插件命令的进度行完成后会被擦掉，成功行去掉 `Successfully`，例如 `✔ Installed plugin: ok@mk (scope: user)`；更新所有 marketplace 时显示 `Updating marketplaces...`，结束时显示 `Updated N marketplace` 或 `Updated N marketplaces`（#1612、#1613）。
- 非终端环境下，进度行后面不再换行，`Adding marketplace…` 使用省略号 `…`（#1610）。
- 命令失败时，错误前只保留一行进度；SSH 克隆失败的提示写出实际的 git 主机，不再一律写 GitHub（#1619）。
- marketplace 克隆的临时目录改为 `temp_git_<时间>_<随机串>..clone`（#1621）。
- `claude plugin marketplace list` 对本地目录来源显示 `Source: Folder (…)`（#1616）。
- marketplace 给插件改名后，已启用的插件按新名称加载，settings 和安装记录迁移到新 id；改名目标为 `null` 时停止加载；改名的插件不算作下架（#1611）。
- `claude plugin update` 不带 `--scope` 时依次在 local、project、user 中查找已安装的作用域；输出只在指定了作用域时才带 ` at <scope> scope`；帮助文本写为 `(default: auto-detect)`（#1632）。
- `/plugin` 删除 marketplace 的确认框列出安装记录里该 marketplace 的全部插件，文案与官方一致：`This will also uninstall N plugins and delete their settings and saved data:`（#1608）。
- marketplace 注册文件损坏时，安装失败并提示 `Marketplace configuration file is corrupted: …`（#1638）。
- `strictKnownMarketplaces` 和 `blockedMarketplaces` 接受 `{"source":"pluginDirectory"}`；不允许任何外部 marketplace 时提示 `No external marketplaces are allowed.`（#1623）。
- `plugin.json` 里可以写 `$schema` 字段（#1562）。

### 测试覆盖

- `src/services/plugins/pluginCliCommands.progress.test.ts`、`src/cli/exit.test.ts`、`src/cli/progress.test.ts`：终端与非终端下的进度行、成功行和失败输出（#1610、#1612、#1619）。
- `src/utils/plugins/marketplaceManager.sshHost.test.ts`、`src/utils/plugins/marketplaceManager.cloneStaging.test.ts`：SSH 提示里的 git 主机和克隆临时目录名（#1619、#1621）。
- `src/cli/handlers/plugins.list.test.ts`：`marketplace list` 的本地目录来源显示（#1616）。
- `src/utils/plugins/pluginBlocklist.renames.test.ts`：插件改名的加载、迁移、`null` 目标和下架判断（#1611）。
- `src/services/plugins/pluginOperations.lifecycle.test.ts`：`plugin update` 自动识别作用域，以及注册文件损坏时的安装报错（#1632、#1638）。
- `src/commands/plugin/ManageMarketplaces.test.ts`：删除 marketplace 时确认框列出的插件（#1608）。
- `src/utils/plugins/marketplacePolicy.pluginDirectory.test.ts`：`pluginDirectory` 策略项（#1623）。
- `src/utils/plugins/skillsDirPlugins.test.ts`、`src/utils/plugins/loadPluginHooks.duplicateName.test.ts`：skills 目录插件的加载、信任和重名处理（#1562）。
- `#1613` 只调整输出文案，由上面的进度与成功行测试覆盖。

## 2026-12-03 - MCP：Skill over MCP 默认关闭，载入前用 skills/get 再确认（对齐官方版本）

### 变更内容

#### 变更

- MCP 服务器提供的 skill 默认不再加载，需要设置 `CLAUDE_CODE_EXPERIMENTAL_SKILL_OVER_MCP=1`，且服务器协议版本不低于 `2026-07-28`；ReadMcpResourceDir 和 Codex Apps 的 skill 不受影响（#1635）。

#### 修复

- MCP skill 清单的校验与官方一致：`resources` 必须写明 uri、digest 和 size；名称为 kebab-case 且与 URI 最后一段相同；必须包含 `SKILL.md`；不能有重复或越出 skill 目录的资源；最多 512 个资源、总计 16 MiB、`SKILL.md` 不超过 1 MiB；载入时核对大小和 sha256（#1635）。
- 载入 MCP skill 前先调用 `skills/get` 再确认一次，内容变化时提示 `MCP skill changed since it was listed`，服务器已不提供时提示 `MCP skill is no longer served`；比较名称时不做 URL 解码（#1642）。

### 测试覆盖

- `src/skills/mcpSkills.test.ts`：默认关闭与开关、协议版本、清单校验的各项上限、载入时的大小与 sha256 核对，以及 `skills/get` 再确认的两种失败提示（#1635、#1642）。

## 2026-12-03 - 终端重绘保留滚动历史、全屏 transcript 搜索修复、Code Mode REPL 跟进官方

### 变更内容

#### 修复

- 主屏幕整屏重绘不再清掉终端的滚动历史，Ghostty 使用与官方相同的清屏序列；alt screen 的行为不变（#1617）。
- 恢复会话里格式不对的工具结果不再让 `/` 搜索和全屏展开检查出错（#1626）。
- 全屏 transcript（`CLAUDE_CODE_NO_FLICKER=1` 时按 `ctrl+o`）里的搜索和读取行不再折叠，`/` 可以搜到它们；Code Mode 下 Grep、Glob、NotebookEdit 显示为 `Search(...)`（#1628）。
- `/clear` 会一并清掉 Poll 结果里的 `tools-used-before-summary` 记录（#1557）。
- Code Mode REPL 中超出上限的待处理调用返回普通错误（#1557）。
- Code Mode REPL 的异步通道因超时或中断丢失上下文后，下一个结果会带上新的上下文提示（#1557）。
- 队列里只有系统事件时，空闲提示符下的 Ctrl-C 和 Esc 不再被吞掉（#1557）。
- Code Mode REPL 脚本结束时取消了未触发的定时器，会在 stderr 给出警告（#1557）。
- Code Mode REPL 脚本失败时只显示一行错误，不再重复显示代码行（#1557）。
- 异步通道调用结束后才到达的 `self.log` 作为迟到事件送达（#1557）。

### 测试覆盖

- `src/ink/terminal.clearTerminal.test.ts`：主屏幕与 alt screen 的清屏序列，以及 Ghostty 的序列（#1617）。
- `src/components/Messages.searchSchema.test.tsx`、`src/utils/terminal.test.ts`、`src/remote/remoteDisplayTools.test.ts`：格式不对的工具结果、全屏 transcript 的搜索与 `Search(...)` 显示（#1626、#1628）。
- `src/commands/clear/caches.test.ts`、`src/hooks/useCancelRequest.test.tsx`、`src/tools/REPLTool/REPLTool.test.ts`、`src/tools/REPLTool/UI.test.tsx`、`src/tools/REPLTool/asyncLane.test.ts`、`src/tools/REPLTool/executor/host.test.ts`：`/clear` 清理、取消按键、待处理调用上限、上下文提示、定时器警告、失败输出和迟到日志（#1557）。

## 2026-12-03 - Mods：模块发布前打开的 pane 不再丢失，主线程卡顿时 hook 不再误判超时

### 变更内容

#### 修复

- Mod 在 `session.start` 返回之后、模块发布之前打开的 pane 现在会正常显示（#1559）。
- 主线程卡顿超过截止时间、且先处理了 `next()` 时，卡顿的时间不再算作 hook 的耗时；每次调用最多补偿一次（#1564）。

### 测试覆盖

- `src/services/mods/uiPanes.test.ts`：模块发布前打开的 pane（#1559）。
- `src/services/mods/dispatchHostStallNext.test.ts`：主线程卡顿时 hook 截止时间的补偿（#1564）。

## 2026-12-03 - claude web 与桌面：工作区文件、Mod 面板页签、自定义图标、用量额度、工具卡片，Coordinator 跟进官方

### 变更内容

#### 新增

- 项目页新增只读的「工作区文件」页签，Windows、Linux、macOS 都可用；隐藏点文件、`credentials` 和 `secrets` 等敏感文件，以及 `node_modules`、`dist`、`build`、`target`、`__pycache__`、`vendor` 目录（#1551）。
- 每个 Mod pane 在侧栏显示为单独的页签（#1553）。
- 可以自定义图标：浏览器读取 `~/.claude/web/icon.png`，桌面应用读取 `~/.claude/desktop/icon.png`；文件不超过 1 MiB、每边不超过 1024 像素，缩放到 128 像素，重启后生效；设置了 `CLAUDE_CONFIG_DIR` 时以它代替 `~/.claude`（#1553）。
- 设置里的用量页显示 OAuth 额度的重置时间（`{time} 重置`），以及「ChatGPT 积分余额」和「可用重置券」（#1545）。
- 侧栏可以查看 tmux 快照、已发送的输入和工具的 JSON；图片可以放大查看；明确信任工作区后会记住这个选择（#1553）。

#### 变更

- GitHub 项目面板改为示例 Mod `examples/mods/github-project`，不随应用打包也不默认启用；项目标题栏的 GitHub 按钮和 `POST /api/projects/:id/github` 接口已移除（#1553）。
- Coordinator 跟进官方：worker 的 `model` 参数生效，设置 `CLAUDE_CODE_COORDINATOR_FORCE_WORKER_INHERIT_MODEL` 时仍沿用 coordinator 的模型；只供用户调用的 skill、隐藏的 skill 和 MCP prompt 返回 "not available in coordinator mode"；`/subtask` 不再显示；coordinator 调用 Bash 时提示交给 worker；提示词同步更新，只在嵌套深度大于 1 时提到 Agent 和并行分派，并新增 "Executing user-approved actions" 一节（#1517）。

#### 修复

- web 对话里的 Bash 卡片折叠时显示命令的第一行非空内容，展开后依次显示说明、完整命令和结果，保留命令原有格式（#1550）。
- Skill 卡片折叠时显示 skill 名称和参数，展开后显示完整内容和结果；输入格式不对或来自旧版本时仍按通用卡片显示（#1550）。
- 嵌套 Coordinator 的通知归到发起它的那次运行下（#1549）。
- 模型 id 含空格或非 ASCII 字符（例如 `Opus 5.5`）时不再返回 400 `Invalid request`（#1512）。
- Coordinator 会话回收后保留原来的 id；同时打开同一会话时共用一个进程；切换模型时清除 effort 设置；服务端在会话开始时发送上下文窗口大小；设置请求按会话区分；重启时取消未完成的审批（#1514）。
- 宽度超过 760px 时详情面板的遮罩不再挡住上方的点击；390px 宽度下标题栏会换行（#1553）。

### 测试覆盖

- `src/web/webServer.test.ts`：含空格和非 ASCII 字符的模型 id、会话回收与并发打开、工作区文件接口、图标和移除的 GitHub 接口（#1512、#1514、#1551、#1553）。
- `src/web/projectsDb.test.ts`、`web/src/protocol.test.ts`：会话 id 保留、上下文窗口和按会话区分的设置请求（#1514）。
- `src/commands/subtask/subtask.test.ts`、`src/coordinator/coordinatorMode.test.ts`、`src/services/tools/toolExecution.unknownTool.test.ts`、`src/tools/AgentTool/builtInAgents.test.ts`、`src/utils/processUserInput/processSlashCommand.test.ts`：Coordinator 的 worker 模型、不可用的 skill 与 prompt、`/subtask` 和提示词（#1517）。
- `src/cli/hostControlRequests.chatgptUsage.test.ts`、`src/cli/print.sdkControlRequests.test.ts`、`src/services/api/usage.test.ts`、`src/services/api/usage-claude.test.ts`、`src/web/account.test.ts`、`web/src/components/Settings.test.ts`：OAuth 重置时间和 ChatGPT 积分、重置券（#1545）。
- `src/tasks/LocalShellTask/foregroundSdkEvents.test.ts`、`src/tools/AgentTool/agentReport.background.test.ts`、`src/utils/task/sdkTaskEvents.test.ts`、`src/web/history.test.ts`、`web/src/projects.test.ts`：嵌套 Coordinator 通知的归属（#1549）。
- `web/src/components/Message.test.ts`：Bash 和 Skill 工具卡片（#1550、#1553）。
- `src/utils/configPathTrust.test.ts`、`web/src/components/WorkspaceFiles.test.ts`、`web/src/components/WorkspacePlacement.test.ts`：工作区文件页签与隐藏规则（#1551）。
- `examples/mods/github-project/tests/github-project.test.ts`、`src/web/web.binary.test.ts`、`web/src/components/ModClient.test.ts`、`web/src/components/ProjectView.test.ts`、`web/src/components/SidePanel.test.ts`、`web/src/tmux.test.ts`：示例 Mod、Mod pane 页签、侧栏查看内容和布局（#1553）。

## 2026-12-03 - claude web 按会话配置插件、MCP、channel 和 hooks，支持配置方案

### 变更内容

#### 新增

- `claude web` 的每个会话可以单独开关插件（含 Mod）、MCP 服务器、channel 和 hooks，不改全局设置：侧栏右键会话选“会话配置”（按键 `C`），运行中的会话保存后以 `--resume` 重启，对话不丢（#796）。
- 新增配置方案：常用组合存成方案，在起始页“◇ 配置方案”菜单里选用；项目设置里可以给协调者指定方案。方案存在 `~/.claude/web/projects.sqlite`（迁移第 8 步），删除方案时引用它的会话和项目回到“无”（#796）。
- Channels 弹窗的每一行标出由哪个会话接收消息，几个会话同时启用时显示数量（#796）。
- 新增只在 `--settings`（flagSettings）里生效的 `sessionMcpServers` 设置，按服务器名覆盖单个进程的 MCP 启用 / 停用（#796）。

#### 变更

- 子进程只读第一个 `--settings`：会话有自己的配置时，`claude web --settings <文件>` 的内容与会话配置合并成一份 JSON 交给子进程；没有配置的会话和以前一样（#796）。

#### 文档

- 新增 `docs/features/web-session-config.md`（简中 / 繁中 / 英文），功能索引三张表和 `web-ui.md` 的会话菜单表同步（#796）。

### 测试覆盖

- 新增 `src/services/mcp/config.sessionMcpServers.test.ts`、`src/server/backends/dangerousBackend.test.ts`、`src/web/sessionConfig.test.ts`、`web/src/sessionConfig.test.ts`：MCP 覆盖、去掉 web 自身的 `--settings`、配置合并与 channel 接收者（#796）。
- 更新 `src/web/projectsDb.test.ts`、`src/web/webServer.test.ts`、`src/server/server.test.ts`：迁移幂等、方案增删改、会话配置接口、协调者方案、重启时保留或替换配置（#796）。

## 2026-12-03 - 插件缓存 GC 单测不再在临时目录堆积用例目录

### 变更内容

#### 修复

- `src/utils/plugins/cacheUtils.gc.test.ts` 的子进程不再生成私有转译缓存（`BUN_RUNTIME_TRANSPILER_CACHE_PATH=0`），用例通过后异步删除自己分配的 `cc-cache-gc-case-*` 目录，只在失败时保留作排查证据；目录分配后立即打印 `PLUGIN_CACHE_GC_OWNED_ROOT`，初始化中途失败也能定位。此前每个用例留下约 18 MB 转译缓存，每次运行约 380 MB，多次运行后占满磁盘（#1696）。

### 测试覆盖

- 新增用例在独立临时根下运行一个子进程用例，断言其退出后自有目录已删除；去掉清理语句时该用例失败（#1696）。
- `bun test src/utils/plugins/cacheUtils.gc.test.ts` 连续两次 21 个用例全部通过，运行后 `$TMPDIR` 中不残留 `cc-cache-gc-*` 目录（#1696）。

## 2026-12-03 - 暂停 workflow 时通知 Claude，停止暂停中的 workflow 时报告 paused

### 变更内容

- 在 `/workflows` 或后台任务列表里暂停 workflow 时，和官方 2.1.332 一样排入一条被动通知：Claude 在你下一条消息里收到 `Task "<描述>" was paused by the user`、"恢复前不会有结果"的说明和续跑用的 `Workflow({scriptPath, resumeFromRunId})`；暂停本身不开新一轮回复（#1408）。
- 对暂停中的 workflow 调用 `TaskStop` 时，错误信息和官方一样写 `(status: paused)`，之前写的是 `(status: pending)`（#1408）。

### 测试覆盖

- `LocalWorkflowTask.stop.test.ts` 覆盖暂停通知的完整文本、重复暂停只排一条、没有工具调用来源时不排通知、停止暂停中的 workflow 不排停止通知，以及 `stopRefusalStatus` 对暂停和已结束任务的返回值。

## 2026-12-03 - MCP OAuth 回调结果页对齐官方版本

### 变更内容

#### 修复

- MCP OAuth 和 XAA IdP 登录完成后，浏览器里的本地回调页改为官方 2.1.322 的样式：像素动画、serif 标题、失败时的错误详情框、跟随系统的浅色/深色主题，成功页 1.5 秒后尝试自动关闭（#1666）。
- MCP OAuth 回调 listener 对 `/callback` 以外的路径返回 404 页面并提示正确的 `redirect_uri`，此前不返回响应、连接一直挂起；state 校验先于 provider 的 `error`，与官方一致（#1666）。

### 测试覆盖

- `src/services/mcp/oauthCallbackPage.test.ts`：MCP 与 XAA 两个 listener 的路径、state、error、code 响应矩阵和状态码，错误文案的 HTML 转义，像素动画与 reduced-motion 静止帧输出（#1666）。

## 2026-12-02 - 记忆工具改为 Recall + Remember：按使用判断过时、可恢复的回收站

### 变更内容

#### 新增

- 新增 `Remember` 工具，用 `action: "remember"` / `"forget"` 写入、同名替换和删除记忆：同时维护文件头、`MEMORY.md` 索引行和检索索引，不再用 Write/Edit/Bash 手工改文件；替换和删除的旧版本放进 `<配置目录>/memory-trash/<项目>/`，保留 30 天后在下一次写入时清理（#1662）。
- 过时提醒改为同时看更新和使用：`Recall` 命中、自动召回和主会话 Read 记忆文件时记录使用时间，连续 60 天既没有更新也没有被用过的记忆才提示先核对；使用记录独立于检索索引，重建索引和 schema 升级都不丢（#1662）。

#### 变更

- `SearchMemory` 改名为 `Recall`，旧名保留为工具别名和权限规则别名，旧会话和已有权限规则照常工作（#1662）。
- 自动召回和 `Recall` 结果标出记忆名，便于直接交给 `Remember` 修正或删除；其他项目的记忆标为只读（#1662）。
- explore / plan / verification 内置子代理禁用 `Remember`，避免并行代理中途改动记忆（#1662）。

#### 文档

- `docs/features/memory.md`（简中 / 繁中 / 英文）改为描述 `Recall` / `Remember`、60 天使用判断和 30 天回收站；`agent-sdk`、`claude-web` 设计与示例同步改名（#1662）。

### 测试覆盖

- 新增 `src/memdir/memoryStore.test.ts`：写入的文件头与索引行、同名替换进回收站、30 天清理、删除时去掉索引行并改写链接、无文件头的旧记忆、删除后检索不到、相似记忆提示、使用记录跨索引重建保留（#1662）。
- 新增 `src/tools/RememberTool/RememberTool.test.ts`、更新 `src/tools/RecallTool/RecallTool.test.ts`：两个 action 的字段互斥、记忆名校验、结果文字、只读与并发标记、旧名别名（#1662）。

## 2026-12-01 - 新增 claude plugin eval：插件评测（规则与 LLM grader、MCP mock、HTML 报告）

### 变更内容

#### 新增

- 新增 `claude plugin eval [target]`：在插件的 `evals/` 下查找用例（`case.yaml`，或 `prompt.md` 加 `graders/*.md`，支持嵌套目录），用独立的 `claude -p` 子进程运行，按 `regex`、`tool_used`、`tool_order`、`file_exists` 打分，输出每次 run、用例汇总表和 `aggregate-result.json`；帮助、选项校验、用例校验报错、目标解析（路径、已安装插件、`@skills-dir`）和终端输出与官方 2.1.332 一致（#1563）。
- 支持 `--runs`、`-j/--concurrency`、`--case`、`--tag`、`--eval-dir`、`--allow-tools`、`--disallow-tools`、`--model`、`--threshold`、`--max-cost-usd`、`--ablation`、`--trust-plugin`、`--keep-temp`、`--output-dir` 和 `--json [文件]`；未达标退出 1，触发费用上限或认证失败中途停止退出 2（#1563）。
- 新增 `claude plugin eval init --bare <名字>`：生成空白用例 `prompt.md` 和 `graders/criteria.md`；还没改掉模板 prompt 的用例会被拒绝运行（#1563）。
- 新增 `llm` / `baseline` grader：由 judge 模型投票 3 次、多数通过，`llm` 支持 `focus`（`last_message` / `trace` / `files`）；`--judge-model` 指定 judge 模型（默认小快模型）；judge 费用计入 run 的 `costUsd` 并单列 `judgeCostUsd`，超过 `--max-cost-usd` 后跳过付费 grader（#1563）。
- 新增 MCP mock：默认不启动插件中没有 mock 的 MCP server，`evals/mocks/<server>/<tool>.md` 提供固定回答（支持 `{{input.<字段>}}`、`error`、`expect`）或 `type: agent` 由模型扮演 server，模型回答会录制到结果目录、可放进 `mocks/.replay/` 回放；`--allow-real-servers` 启动没有 mock 的真实 server，`--mocks off` 全部使用真实 server（#1563）。
- 新增 HTML 报告：有 run 时在结果目录写 `report.html`，`--report <路径>` 写到指定位置；每次 run 的 trace 保存到结果目录 `traces/` 并在 `tracePath` 中给出（#1563）。
- `claude plugin eval init` 在终端中启动引导式用例编写会话，非终端环境按官方提示回退到空白模板；信任提示会说明信任的是整个 git 仓库（#1563）。
- `--scaffold` 只输出官方的提示，与官方 2.1.332 一样不运行任何 scaffold 脚本（#1563）。

#### 已知问题

- `--publish-report` 不上传：官方发布到 claude.ai artifacts（Anthropic 托管服务），本版本只输出“Publishing is unavailable…”并保留本地报告（#1563）。
- 用例的子进程只在用例 `allowed_tools` 或 `--allow-tools` 明确写出时才提供 `Glob` / `Grep`（本版本默认用内置的 bfs/ugrep 经 Bash 搜索），官方 2.1.332 总是提供（#1563）。
- agent mock 的回放文件名哈希与官方不同，官方录制的回放文件不能直接复用；`tracePath` 指向结果目录中保留的 trace，而官方指向运行后即删除的临时文件（#1563）。

#### 文档

- `docs/features/plugins-marketplace.md` 新增 `claude plugin eval` 一节，说明 grader、MCP mock、报告与引导式 init，并记录与官方的差异（#1563）。

### 测试覆盖

- `src/utils/plugins/eval/discovery.test.ts`：嵌套和 prose 用例、各类无效用例的报错原文、`--case` / `--tag` 对加载失败用例的过滤（#1563）。
- `src/utils/plugins/eval/judge.test.ts`、`mocks.test.ts`、`htmlReport.test.ts`：judge 投票与证据截断、baseline 路径限制、mock 文件校验与 expect 匹配、HTML 报告结构与转义（#1563）。
- `src/utils/plugins/eval/graders.test.ts`、`config.test.ts`、`report.test.ts`：trace 解析与各 grader 的说明文字、工具授权、eval 目录解析、表格 / 页脚格式和 `aggregate-result.json` 在有无 ablation 时的字段（#1563）。

## 2026-12-01 - web 与桌面版插件管理：卸载不再被 CLI 撤销，补齐内置插件、配置和安装作用域

### 变更内容

#### 新增

- web 与桌面版插件对话框新增"内置插件"区，列出并开关 `cc-plugin-agents-md`、`cc-plugin-plugin-authoring` 等内置插件；telemetry、privacy 不列出，经接口启用返回 422（#1661）。
- 插件"配置"表单（`GET/PUT /api/ext/plugins/:id/config`）：与 CLI `/plugin` 配置共用校验和安全存储，敏感值不回显，留空保持原值（#1661）。
- 从 marketplace 安装时可选择安装到用户、项目或本地作用域（#1661）。
- 桌面版添加 marketplace 时接受本地目录和 ssh 地址；网页版仍只接受 `owner/repo` 和 https URL（#1661）。
- marketplace 页新增"全部刷新"；移除 marketplace 后提示同时卸载了哪些插件（接口返回 `removedPluginIds`）（#1661）。

#### 修复

- 在 CLI、网页版或桌面版卸载插件、移除 marketplace 时，同时清掉三个应用用户 `settings.json` 中对应的 `enabledPlugins` 与 `extraKnownMarketplaces`，下一次 CLI 启动不再把它装回来；界面注明"会从所有应用移除"。启用状态仍按应用独立（#1661）。
- web 插件列表以 `installed_plugins.json` 为准：CLI 装的插件显示为已安装，未在本应用启用时显示为关闭；按插件实际的安装作用域卸载和更新，`--plugin-dir` 会话插件不再显示卸载按钮（#1661）。
- marketplace 同名或名称非法时返回 422 且不改动已有 marketplace；`known_marketplaces.json`、`installed_plugins.json` 损坏或插件加载失败时在对话框中显示错误，不再整页 500 或静默丢弃；列表每次读取最新状态（#1661）。
- 插件改动后通知该服务的所有存活会话重新加载插件，而不只是当前打开的会话（#1661）。

### 测试覆盖

- `src/services/plugins/pluginOperations.appProfiles.test.ts`：web 卸载后三份 settings 都被清理、重复清理不改写文件、解析失败的文件不动、独立进程的 CLI 启动不再装回（含对照）、project 作用域卸载、移除 marketplace 后 CLI 不再加回（#1661）。
- `src/web/extensions.test.ts`：已安装列表与作用域、按实际作用域更新/卸载、内置插件开关与 telemetry/privacy 拒绝、配置读写与敏感值、会话插件、损坏注册表与加载失败、全部刷新与 `removedPluginIds`、仅桌面版接受本地来源、同名 marketplace 422，以及接口路由向所有存活会话广播 `reload_plugins`（#1661）。
- `web/src/components/zhText.test.ts`：扩展对话框中的每条中文文案都有英文翻译（#1661）。

## 2026-12-01 - 内置插件改用 cc-plugin-* id，AGENTS.md 由插件加载（对齐官方版本）

### 变更内容

#### 新增

- 内置插件改用官方 2.1.332 的 id：`cc-plugin-agents-md@builtin`、`cc-plugin-diff@builtin` 和新增的 `cc-plugin-plugin-authoring@builtin`（提供 `plugin-authoring` skill，停用后该 skill 不再出现）。启动时把 user settings 中 `enabledPlugins` 与 `pluginConfigs` 的旧键（`agents-md@builtin`、`diff@builtin`、`plugin-authoring@builtin`）迁到新 id，已有的新 id 不被覆盖；迁移前读取时新 id 优先、旧键兜底（#1659）。
- `claude plugin list` 在已安装插件之后列出 `Built-in plugins:`，JSON 输出追加 `version: "unknown"`、`scope: "user"` 的内置插件行，有选项的插件带 `hasUserConfig: true`；`plugin enable|disable` 接受旧 id，写入新 id 并删除该插件的旧键，输出 `✔ Successfully enabled plugin: cc-plugin-…`；`plugin details` 接受旧 id（#1659）。
- 后台清理删除本版本不使用、且超过 `cleanupPeriodDays` 未被使用的内置 Mod 缓存树及其 declarations 缓存（#1659）。

#### 变更

- `AGENTS.md` 改由 `cc-plugin-agents-md` 加载，与官方 2.1.332 一致：默认只在项目没有 `CLAUDE.md` 时加载；`instructionFiles` 为 `claude-md-and-agents-md` 时两者都加载，`claude-md` 不加载，`managed-only` 不加载项目说明；停用该插件后不加载 `AGENTS.md`。此前总是同时加载 `AGENTS.md`（#1659）。

#### 修复

- `enabledPlugins["cc-plugin-telemetry@builtin"]` 不再影响任何行为；`cc-plugin-telemetry@builtin`、`cc-plugin-privacy@builtin` 等本版本不发布的 id 执行 `plugin enable|disable` 时报 `is not a built-in plugin`，退出码 1，不写设置（#1659）。

### 测试覆盖

- `src/plugins/builtinPluginIds.test.ts`、`src/migrations/migrateBuiltinPluginIds.test.ts`：别名解析、新 id 优先、迁移可重复执行且不覆盖新 id（#1659）。
- `src/services/plugins/pluginOperations.test.ts`、`src/cli/handlers/plugins.list.test.ts`：启停写新 id 删旧键、未知 id 不写设置、列表文本与 JSON（#1659）。
- `src/utils/claudemd.prompt.test.ts`、`src/skills/bundled/pluginAuthoring.test.ts`、`src/services/mods/telemetry.test.ts`、`src/plugins/bundled/staleTrees.test.ts`、`src/plugins/builtinMods.test.ts`：核心只加载 `CLAUDE.md`、authoring 插件启停、遥测键无效、过期缓存清理（#1659）。

## 2026-12-01 - plugin install 支持 --marketplace：先添加 marketplace 再安装（对齐官方版本）

### 变更内容

#### 新增

- `claude plugin install <plugin> --marketplace <source>` 先添加 `<source>` 处的 marketplace（总是写入 user settings，与 `-s` 无关），再从中安装 `<plugin>`；source 已添加时输出 `Marketplace '<name>' is already added` 并直接安装。用法错误、插件名检查、同名不同源的拒绝提示、无法作为 plugin id 一部分的 marketplace 名、退出码均与官方 2.1.332 一致；安装失败时保留已添加的 marketplace，不回滚（#1571）。
- `/plugin install <plugin> --marketplace <source>`：新 source 先弹出 `Add marketplace?` 确认，按 `y` 添加后进入该插件的详情与安装范围选择，按 `n` 取消且不输出；source 已添加时直接进入该插件；用法错误作为命令输出显示。`/plugin help` 增加对应一行（#1571）。

#### 修复

- `claude plugin install` 的非法 scope 提示改为 `Unknown scope "x". Use one of: user, project, local.`，与官方 2.1.332 一致（#1571）。
- 非终端下进度行之后失败（如 `Installing plugin "…"...` 后安装失败）时，先结束 stdout 上的进度行，错误只占一行、不再追加空行，与官方 2.1.332 一致（#1571）。

### 测试覆盖

- `src/cli/handlers/plugins.installFromSource.test.ts`：用法、插件名、scope 的检查顺序，添加后写入 known_marketplaces 与 user settings 的 `extraKnownMarketplaces`，已添加 source（含末尾斜杠）不重复添加，同名不同源被拒绝且原条目不变，非法 marketplace 名被拒绝，安装失败后 marketplace 保留（#1571）。
- `src/commands/plugin/parseArgs.installFromSource.test.ts`、`src/utils/plugins/installFromSource.test.ts`：CLI 与 slash 两种用法行的错误原文、`--marketplace=` 形式与不带 `--marketplace` 时行为不变（#1571）。
- `src/cli/progress.test.ts`：非终端下失败时结束进度行、错误不带空行（#1571）。
## 2026-12-01 - 插件：headless 启动时安装 settings 声明的 marketplace 上已启用的插件（对齐官方版本）

### 变更内容

#### 修复

- `claude -p` 启动时，user/project settings 的 `extraKnownMarketplaces` 新加入或更新的 marketplace 上，`enabledPlugins` 已启用的插件在本次运行就写入 `installed_plugins.json` 并完成缓存，`plugin list` 随即显示为已安装；此前要到下一次运行才安装。和官方 2.1.332 一样，没有启用的依赖不会自动补装，`plugin list` 显示 `Dependency "…" is not installed`；交互模式不变（#1650）。

### 测试覆盖

- `src/utils/plugins/headlessPluginInstall.test.ts`：在隔离的配置目录下，headless 安装第一次运行就记录 settings marketplace 上启用的插件；只启用依赖方时不补装依赖（#1650）。
## 2026-12-01 - 插件：安装 git 来源的插件不再把 .git 留在缓存里（对齐官方版本）

### 变更内容

#### 修复

- `claude plugin install` 安装 `github`、`url` 来源的插件时，`cache/<marketplace>/<plugin>/<version>/` 里不再留下 `.git`；`installed_plugins.json` 照常记录 `gitCommitSha`，与官方 2.1.332 一致。之前装好的版本要重新安装或升级到新版本后才会去掉 `.git`（#1655）。

### 测试覆盖

- `src/utils/plugins/pluginInstallationHelpers.install.test.ts`：`url` 来源的插件安装后版本目录只有插件文件，并记录 commit（#1655）。
## 2026-12-01 - 插件：与 marketplace 同名的插件更新和重新下载不再删掉已安装版本（对齐官方版本）

### 变更内容

#### 修复

- 插件名与 marketplace 名相同、来源为远程（如 `remotion@remotion`）时，`claude plugin update` 和启动时重新下载不再删除 `cache/<marketplace>/` 下已安装的版本，也不再报 `Failed to download/cache plugin …: ENAMETOOLONG`；下载留在自己的临时目录里，复制失败时也会清掉，与官方 2.1.332 一致（#1645）。

### 测试覆盖

- `src/utils/plugins/pluginLoader.marketplaceNamedPlugin.test.ts`：插件与 marketplace 同名时，下载不覆盖已安装版本，新版本发布到 `cache/<marketplace>/<plugin>/<version>/`，下载目录删掉后 `cache/<marketplace>/` 下只剩插件目录（#1645）。
## 2026-12-01 - 插件：marketplace 注册或缓存读不了时 plugin list 显示加载失败（对齐官方版本）

### 变更内容

#### 修复

- `known_marketplaces.json` 损坏时，已启用的 marketplace 插件在 `claude plugin list` 里显示 `✘ failed to load` 和 `Marketplace … not found`，不再按 settings 声明从文件夹读取并显示 `✔ enabled`；修好或删除该文件后恢复从文件夹读取，与官方 2.1.332 一致（#1651）。
- 某个注册条目不合法时，其他 marketplace 照常加载，但插件不再从文件夹原地读取；该条目缺少 `installLocation` 时其插件显示 `Marketplace … not found`，与官方 2.1.332 一致（#1651）。
- git marketplace 的 clone 被删除后，插件显示 `Marketplace … failed to load: cache-miss`；运行 `claude plugin marketplace update <名称>` 重新 clone 后恢复，与官方 2.1.332 一致（#1651）。
- 已停用插件的 marketplace 读不了时只显示 `✘ disabled`，不附加错误；`known_marketplaces.json` 与 `installed_plugins.json` 都损坏时，`claude plugin uninstall` 报 `not found in installed plugins`，不再提示换 scope（#1651）。
- `claude plugin list --json` 为每条加载错误增加 `errorDetails`，按官方 2.1.332 给出 `type` 以及涉及的 `plugin`、`marketplace`、`path` 或 `dependency`（#1651）。

### 测试覆盖

- `src/cli/handlers/plugins.list.corruptState.test.ts`：注册文件损坏及修复后恢复、单个条目不合法、git clone 缺失及 update 后恢复、已停用插件、`errorDetails` 字段，以及两个文件都损坏时的 uninstall 提示（#1651）。
## 2026-12-01 - 插件：带 BOM 的 hooks 文件让插件加载失败，validate 的 .mcp.json BOM 条目排序（对齐官方版本）

### 变更内容

#### 修复

- `hooks/hooks.json` 或 plugin.json 列出的 hooks 文件以 UTF-8 BOM 开头时，插件加载失败，`claude plugin list` 显示 `failed to load` 和 `Hook load failed: JSON Parse error: Unrecognized token ’ ’`，与官方 2.1.332 一致；此前本地去掉 BOM 后照常加载，和 `plugin validate` 给出的 “At runtime this breaks the entire plugin load” 对不上。plugin.json 和 marketplace.json 仍然接受 BOM（#1565）。
- `Hook load failed` 的原因按官方写法输出：多行合成一行，`"` 和 `'` 换成 `”` 和 `’`（#1565）。
- `plugin validate` 对 `.mcp.json` 的 `MCPJSON_UNPARSEABLE`（BOM）条目排在 README、LICENSE 之后，普通输出和 `--json` 与官方 2.1.332 一致（#1565）。

### 测试覆盖

- `src/utils/plugins/pluginLoader.bom.test.ts`：带 BOM 的 hooks.json 让插件加载失败并给出官方原文；hook 加载错误的单行与引号处理（#1565）。
- `src/cli/handlers/plugins.validate.test.ts`：`.mcp.json` BOM 条目在 directory findings 中的顺序（#1565）。

## 2026-11-27 - Mods：validate 不再读取其他插件的 contract，停止 workflow 不再另起一轮（对齐官方版本）

### 变更内容

#### 修复

- 不在 session 内运行的 `claude plugin validate` 不再读取其他已安装插件的类型 contract：其他插件的 state 键一律列为 `not checked`，也不再因其他插件的 contract 读不了而给出警告，与官方 2.1.329 一致（#1408）。
- 在 agent 面板按 `x` 或在 `/workflows` 里停止运行中的 workflow 时，不再输出 `Dynamic workflow … stopped` 并开始新一轮；模型在用户下一条消息里收到 `Task "…" was stopped by the user.` 通知和恢复方式，与官方 2.1.329 一致（#1408）。

#### 文档

- `docs/features/mods.md` 说明独立运行的 validate 不检查其他插件的 contract，并记录未对齐的一项：官方 validate 会对 `.ts`、`.tsx`、`.mts` hooks 做 TypeScript 检查（如 TS7006），本地不做，可自行运行 `tsc -p`（#1408）。
- `docs/features/workflows.md` 更新停止 workflow 后的行为（#1408）。

### 测试覆盖

- `src/cli/handlers/plugins.validate.test.ts`：独立运行时其他插件已声明、未声明的 state 键都列为 not checked，contract 缺失时不警告（#1408）。
- `src/tasks/LocalWorkflowTask/LocalWorkflowTask.stop.test.ts`、`src/tools/WorkflowTool/workflowNotifications.test.ts`：停止通知的原文、重复停止、已暂停和没有 tool call 的 workflow，以及 SDK `stopped` 事件只发一次（#1408）。

## 2026-11-27 - 新增 /fork：复制对话到后台会话，/tasks 增加 Forks 分组

### 变更内容

#### 新增

- 新增 `/fork [prompt]`：把当前对话复制成一个新的后台会话，前台会话不退出；带的一句话是副本的第一件事，不带就停在输入框。副本名为 `原会话名 ⑂ 这句话`，沿用权限模式和模型，在 git 仓库里会被提示先建自己的 worktree。还没发过消息时提示 `Nothing to fork yet. Send a message first.`，safe / bare 模式下拒绝（#1412）。
- `/tasks` 最下面新增 Forks 分组，列出从这个会话复制出去的后台会话，打开期间每 2 秒刷新；按 `x` 先确认 `Stop this fork?`，只停选中的那个，并留下 `Stopped fork: …` 或 `Couldn't stop fork: …`（#1412）。

#### 变更

- `/branch` 不再带 `/fork` 别名（#1412）。

### 测试覆盖

- `src/commands/fork/fork.test.ts`：副本命名、空对话拒绝；`src/daemon/supervisor.test.ts`：fork 以 `--resume <父会话> --fork-session --session-id <新 id>` 启动，其他启动参数不变；`src/components/tasks/forkItems.test.ts`、`BackgroundTasksDialog.rows.test.tsx`：只列本会话的副本、在跑的排前、取 ⑂ 后的名字、`x` 取消不停止、确认后只停选中的副本、停不掉时提示（#1412）。

## 2026-11-27 - Hooks：terminalSequence 和未信任文件夹的 agent hook 日志对齐官方

### 变更内容

#### 新增

- hook 的 JSON 输出支持 `terminalSequence`：交互界面里把它写到终端，用来改标题或发桌面通知。只接受 OSC 0、1、2、9、99、777 和单独的 BEL，最多 4096 字节，OSC 9 的内容不能以数字开头（`9;4` 进度条除外）；不符合时整段丢弃并记 debug 日志。`-p` 和 SDK 下丢弃。`Expected schema` 提示块加上 `terminalSequence: "string (optional)"`，和官方 2.1.329 一致（#1472）。

#### 修复

- 未信任文件夹里跳过项目 agent 的 frontmatter hook 时，debug 日志补上官方的后半句：在该文件夹运行一次 Claude Code 并接受信任框，或在全局配置里把这个项目的 `hasTrustDialogAccepted` 设为 `true`（#1472）。

### 测试覆盖

- `src/utils/hooks/terminalSequence.test.ts`：允许的 OSC 和 BEL 按终端重建（kitty、tmux），内容里的控制字符去掉，OSC 9 进度条放行、其他数字开头拒绝，超长、未结束、夹带其他转义、不在白名单的序列整段拒绝，写入只交给最后注册的界面（#1472）。
- `src/utils/hooks.sourceScope.test.ts`：对话中和对话外的 hook 返回的 `terminalSequence` 被写出，被拒的只记日志；`src/utils/hooks.validation.test.ts`：提示块含 `terminalSequence`（#1472）。
- `src/tools/AgentTool/runAgent.frontmatterHooksTrust.test.ts`：跳过日志带上如何信任文件夹，名字里的控制字符换成空格；`src/utils/model/modelSwitchHooks.test.ts`：阻断原因里的字素清理后保持完整（#1472）。

## 2026-11-27 - claude reset-identity 不改写其他 profile 里读不了的 .claude.json

### 变更内容

#### 修复

- `claude reset-identity` 处理另一个 profile（如当前是 `web` 时的共用文件或 `desktop`）的 `.claude.json` 时，加锁后重读失败或解析不了，就不再用默认值改写它，命令报告这个文件没有改动并以非零状态退出（#1528）。

#### 文档

- `docs/features/telemetry.md` 说明自定义 profile（如 `CLAUDE_CODE_SETTINGS_PROFILE=foo`）只有是当前 profile 时才会被 `claude reset-identity` 处理（#1528）。

### 测试覆盖

- `src/utils/saveGlobalConfigFile.test.ts`：当前 profile、共用文件和另一个 profile 的 `.claude.json` 各自写入并备份到自己的 `backups/`；另一个 profile 的文件解析不了或读不了时返回 false，文件和各 `backups/` 都不变（#1528）。

## 2026-11-27 - Agent：后台通知里交回的报告不加 hand-back frame

### 变更内容

#### 修复

- 后台子代理用 SubagentHandback 交回报告后，完成通知和等子任务时的通知里，结果和官方一样是原文，不再加 `[Subagent hand-back]` frame、不再逐行缩进；`SECURITY WARNING` 这类审查提示是结果的第一行。前台结果和续跑报告的 frame 不变（#1537）。

### 测试覆盖

- `src/tools/AgentTool/AgentTool.handbackFrame.test.ts`：provenance 开启时，交回的报告在后台通知里是原文，审查提示在第一行，worktree 提示以空行隔开放在最前；agent.report 改写后的报告也一样（#1537）。
- `src/utils/subagentHandback.test.ts`、`src/tools/AgentTool/runAgent.handback.test.ts`：provenance 开或关，交回的报告读出来都是原文（#1537）。

## 2026-11-27 - 新增 claude reset-identity：退出登录后换一个 device id

### 变更内容

#### 新增

- 新增 `claude reset-identity`：退出登录后清除共用 `.claude.json` 和 `claude web`、桌面应用各自 `.claude.json` 里的 `userID`、`firstStartTime`、`claudeCodeFirstTokenDate`，并删除 `~/.claude/telemetry/` 里还没发出的 `1p_failed_events.*`，下次启动生成新的 device id；`--dry-run` 只列出内容，`-y` 跳过确认（#1528）。
- 还有 Claude 账号登录、`/login` 保存的 API key，或任一 `.claude.json` 里有 `oauthAccount`、`primaryApiKey` 时拒绝执行，并给出对应 profile 的退出命令；设了 `ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN`、`CLAUDE_CODE_OAUTH_TOKEN` 时只警告（#1528）。
- 读不了的 `.claude.json` 不改写，任一文件写入失败时以非零状态退出、不显示成功；`backups/` 里的旧备份不删除，输出里会提示（#1528）。

### 测试覆盖

- `src/cli/handlers/resetIdentity.test.ts`：重置后保留其他配置；web、desktop profile 一起重置；profile 里有登录信息时拒绝；写入被拒和 profile 无法解析时退出 1、不显示成功；`--dry-run`、重复运行和环境变量凭据警告（#1528）。

## 2026-11-27 - 删除 /feedback 和会话中的问卷

### 变更内容

#### 需要用户处理的行为变化

- `/feedback`（别名 `/bug`）已删除，不再把对话记录、git 状态和最后一次 API 请求上传给 Anthropic；打开 `CLAUDE_CODE_ENABLE_ANTHROPIC_TELEMETRY=1` 后也一样（#1533）。
- 会话中的满意度问卷、记忆问卷、压缩后问卷、挫败感检测和对话记录分享提示已删除，不再弹出、不再上传对话记录；宿主发来的 `submit_feedback` 请求返回 `Feedback is not available in this build`（#1533）。

### 测试覆盖

- `src/commands/immediate.test.ts`：去掉 `/feedback` 后其余命令仍在运行中立即打开；删除随命令一起移除的 `src/commands/feedback/index.test.ts` 和 `submitTranscriptShare.test.ts`（#1533）。

## 2026-11-27 - 1P 事件：OAuth token 缺 user:profile scope 时直接丢弃，不再反复写盘

### 变更内容

#### 修复

- 打开 `CLAUDE_CODE_ENABLE_ANTHROPIC_TELEMETRY=1`、OAuth token 缺 `user:profile` scope 时（例如 `CLAUDE_CODE_OAUTH_TOKEN` 传入的 token），1P 事件直接丢弃，不再存到 `~/.claude/telemetry/` 退避重试。原来失败 8 次后计数清零，只要还有新事件，就大约每 70 秒写一次盘，一直持续到会话结束。还没信任工作目录、OAuth token 过期时仍先存盘、退避重试。

### 测试覆盖

- `src/services/analytics/firstPartyEventLoggingExporter.test.ts`：缺 `user:profile` 时导出返回失败，不发请求、不写 `telemetry/` 目录、不安排重试；token 过期时仍写入队列并安排一次重试。

## 2026-11-27 - 插件命令对齐官方：validate 检查 marketplace 条目、重复安装保留记录、plugin list 显示读取目录和覆盖提示

### 变更内容

#### 需要用户处理的行为变化

- 对 marketplace 运行 `claude plugin validate` 时，各本地条目（`source` 以 `./` 开头）的 `plugin.json` 也会校验，结果的路径前缀为 `plugins[i] plugin.json → `；条目的 `plugin.json` 有错时整体校验失败。缺少描述的 warning 路径由 `metadata.description` 改为 `description`（#1521）。

#### 新功能

- `claude plugin list` 对直接从 marketplace 目录读取的插件显示 `Read from: <目录>`，版本取该目录 `plugin.json` 里的版本；user 设置禁用、但其他设置来源又启用的插件显示 `Note: Disabled in ~/.claude/settings.json but still loads — ...`。`--json` 增加 `readFromFolder`、`folderVersion`、`notes`、`projectEnabled` 字段（#1521）。
- `claude plugin marketplace remove` 列出随之卸载的插件，并说明重新使用的方法（#1521）。

#### 修复

- 安装一个在该 scope 已启用、安装记录和文件都在的插件时，不再重新安装和重写记录，返回 `Plugin "<id>" is already installed (scope: <scope>)`；原本是作为依赖自动安装的，只改为手动安装并注明 `marked as manually installed`。直接从 marketplace 目录读取的插件附带读取目录，以及目录版本与记录版本不同时更新记录的命令。缺少的依赖这时会补装，输出末尾附 `(+ N dependency: …)`，装不上的附 `— N dependency still unresolved: …`，所属 marketplace 没添加时再问 `Is the "<市场>" marketplace added?`；依赖已安装但未启用时仍完整重装（#1521）。
- 在指定的 marketplace 里找不到插件时，提示本地副本可能过期，并给出 `marketplace update` 命令（#1521）。

### 测试覆盖

- `src/utils/plugins/validatePlugin.test.ts` 覆盖 marketplace 条目 `plugin.json` 损坏、缺字段和不存在三种情况。
- `src/services/plugins/pluginOperations.dependencies.test.ts` 覆盖重复安装去掉 auto 标记、不改记录和读取目录提示，以及已安装插件补装缺少的依赖（含 project 范围）、marketplace 没有列出这个依赖时的 `still unresolved` 输出、依赖所属 marketplace 未添加时的提示、依赖被禁用时完整重装；`src/utils/plugins/dependencyResolver.test.ts` 覆盖 `still unresolved` 后缀的单复数、`and N more.` 和两种 marketplace 提示。
- `src/cli/handlers/plugins.list.test.ts` 覆盖 `plugin list` 文本与 JSON 输出、找不到插件时的提示和 `marketplace remove` 的输出。
- 66 个插件相关测试文件与 origin/dev 对比运行，没有新增失败；补装依赖的改动之后，`src/services/plugins`、`src/utils/plugins` 和 `src/cli/handlers/plugins*` 下 51 个测试文件 306 项通过，失败的 5 项（`commandSource`、`managedPlugins`、`refresh`）在 dev `f877d82e` 上同样失败。

## 2026-11-27 - Agent 结果按官方 hand-back 格式交回，前台 agent 的 SDK 通知带报告，Workflow 详情面板适配全屏 modal

### 变更内容

#### 需要用户处理的行为变化

- 父 agent 读到的普通 Agent 结果改为与官方 2.1.329 一样的单块 hand-back 格式：harness note 缩进放在上方，下面是 `[Subagent hand-back]` frame 和逐行缩进的报告，agentId/usage trailer 在同一块里。空报告显示 `(Subagent completed but returned no output.)`。门控是 `tengu_melodic_wolf`，默认开启；设 `CLAUDE_CODE_HANDBACK_PROVENANCE=0` 时所有 Agent 结果都是原文，包括 SubagentHandback 交回的报告和后台通知里的结果（#1520）。

#### 新功能

- 前台 agent 的结果上方加 `<tools-used-before-summary>` 提示，列出子 agent 用过、父 agent 还没见过的工具，嵌套 agent 用过的也算。workflow 的 `agent()` 和脚本内部调用不加（#1520）。

#### 修复

- 轮数上限提示和 auto mode 审查警告改为 frame 上方的 harness note，不再混进报告正文。没交付报告的 hand-back 只显示提示（#1520）。
- 前台 agent 的 SDK `task_notification` 改在报告确定后发出，summary 是父 agent 读到的报告，出错时是错误信息；`task_updated` 仍立即发出（#1520）。
- Workflow 详情面板在全屏 modal 里按 modal 的宽高排版，分隔线交给 modal 画，去掉 Dialog 多出的空行，不再折行，按键提示也不再被挤出屏幕（#1520）。

### 测试覆盖

- `src/tools/AgentTool/AgentTool.handbackFrame.test.ts`：单块格式、tools-used 过滤与跳过、嵌套 note、workflow 调用、空报告、withheld、门控关闭（含 SubagentHandback 交回的报告）（#1520）。
- `src/tools/AgentTool/agentReport.foreground.test.ts`、`AgentTool.receipt292.test.ts`、`runAgent.handback.test.ts`：前台通知的时机和 summary，trailer 位置（#1520）。
- `src/utils/subagentHandback.test.ts`：门控关闭时 SubagentHandback 交回的报告读作原文，警告在第一行（#1520）。
- `src/components/tasks/WorkflowDetailDialog.layout.test.tsx`：80/120/180 列下独立与 modal 两种布局的宽度、行序和高度（#1520）。
- 对照：haiku headless 下 6 个场景（前台、后台、嵌套、workflow、Explore、SendMessage 续跑）与官方 2.1.329 各跑 3 到 4 轮，最终版本的结果和 tool_result 结构一致；Agent 相关的 114 个测试文件逐个运行（292 项通过），与 dev `f877d82e` 基线（同一批文件中已有的 113 个，283 项通过）相比没有新增失败。

## 2026-11-27 - 非 first-party 会话不再向 Anthropic 发起信息采集和配置拉取

### 变更内容

#### 需要用户处理的行为变化

- 用网关（非官方 `ANTHROPIC_BASE_URL`）、Bedrock / Vertex / Foundry 或 OpenAI 模式时，不再加载 claude.ai MCP connectors，不再拉取 Grove、referral passes、OAuth 账号信息、fast mode 状态和官方 MCP registry，也不再用网关的 API key 查 Anthropic 账号资料。用 claude.ai 账号登录、同时通过代理设了 `ANTHROPIC_BASE_URL` 的会话也按网关处理（#1526、#1527）。
- 这类会话的模型请求里，`metadata.user_id` 只带 `session_id` 和 `CLAUDE_CODE_EXTRA_METADATA` 的字段，不再带 device id 和账号 id；靠 device id 区分用户的网关需要改用别的字段（#1527）。
- 打开 `CLAUDE_CODE_ENABLE_ANTHROPIC_TELEMETRY=1` 后，1P 事件只在 first-party 会话里、带这个会话自己的 Anthropic 凭据发送，不再匿名发送或在 401 后去掉凭据重发；OpenAI 模式下也保持关闭。凭据暂时不可用时事件先存盘，退避重试，失败 8 次后丢弃（#1524、#1525）。

### 测试覆盖

- `src/services/analytics/firstPartyEventLoggingExporter.test.ts`：没有 Anthropic 凭据时不发送；带凭据时只发往 `api.anthropic.com`；401 后不去掉凭据重发；非 Anthropic provider 打开遥测开关后分析仍关闭（#1525）。
- `src/services/api/claude-metadata.test.ts`、`src/services/oauth/getOauthProfile.test.ts`、`src/services/mcp/officialRegistry.test.ts`：first-party 会话保留 device id 和账号 id、照常查账号资料；网关、OpenAI、Bedrock、Vertex 下只带 `session_id` 和额外 metadata、不把 API key 发给 Anthropic、不拉 registry（#1527）。

## 2026-11-27 - Bash：Read allow 规则下的选项值不再被报为 deny

### 变更内容

#### 修复

- 允许读取某个目录后（例如选了“本会话允许读取 <dir>”），`grep -rn X --exclude-dir=<dir>/node_modules <dir>` 这类 `--opt=<路径>` 不再被误拒为 `Option value '<dir>/...' was blocked by a deny rule.`；真正匹配 Read deny 规则的选项值仍然拒绝（#1531、#1530）。

### 测试覆盖

- `src/tools/BashTool/bashPermissionHardening.test.ts`：Read allow 规则覆盖的选项值不再返回 deny。

## 2026-11-27 - claude web 与桌面应用使用各自的 settings.json 和 .claude.json

### 变更内容

#### 需要用户处理的行为变化

- `claude web` 改读写 `~/.claude/web/settings.json` 和 `~/.claude/web/.claude.json`，桌面应用改用 `~/.claude/desktop/` 下的同名文件，不再改动命令行用的 `~/.claude/settings.json` 和 `~/.claude.json`。首次启动时从命令行那份复制，那份不存在时写 `{}`；之后两边不再同步。会话继承 `CLAUDE_CODE_SETTINGS_PROFILE`，设为空字符串可回到共用一份。
- 网页里改 base URL、界面名称、功能开关、记忆开关不再影响终端里的 claude。Linux 和 Windows 上网页里保存的 API key 存在 web 那份 `.claude.json`，终端里的 claude 读不到；OAuth 凭据和 macOS 钥匙串仍共用。
- 按命令行解析出的 `web` 子命令识别，`web` 前面带任何 root 选项（`--model`、`--debug`、`--add-dir` 等）都用 web 那份；`--settings` 指定的文件只读，修改写进 web 或 desktop 那份。

#### 修复

- web 和桌面应用的 `.claude.json` 备份存在各自目录的 `backups/` 下，损坏恢复不会拿另一边的备份。
- 使用独立设置时，命令行那份 settings.json 仍按设置文件保护：工具修改要确认，沙箱禁止写入。

### 测试覆盖

- `src/utils/settingsProfile.test.ts`：`web --stdio` 识别为桌面应用（`--` 之后的不算）；首次启动复制、已有文件不覆盖、没有可复制的文件时写 `{}`、空值和非法名字回到共用文件；写入只进 profile 文件；命令行那份 settings.json 仍被认作设置文件。
- `src/web/web.binary.test.ts`：hooks 弹窗读 `web/settings.json` 里手加的 hook；Auth 子菜单保存的 base URL 和 API key 写进 `web/settings.json`、`web/.claude.json`，命令行那份 settings.json 不含这个 base URL。
- 打包后的 `built-claude` 在隔离配置目录里实测：`web` 和 `web --stdio` 分别建出 `web/`、`desktop/` 两份，经 `PATCH /api/settings` 改的值只进 `web/`，会话子进程带 `CLAUDE_CODE_SETTINGS_PROFILE=web`，`-p` 仍用共用文件。`--model opus web`、`--add-dir <dir> --settings <file> --setting-sources user,project web` 用 `web/`，`--debug --name x web --stdio` 用 `desktop/`，`--model opus mcp list` 不建目录；带 `--settings` 启动时 `PATCH /api/settings` 只改 `web/settings.json` 和 `web/.claude.json`，`--settings` 文件和命令行那份都不变。

## 2026-11-26 - Mods 跟进官方新版：生命周期与主题宿主、加载与校验报错、hook 的 next 写法、热重载通知、$.store 新位置

### 变更内容

#### 需要用户处理的行为变化

- 注册了 `$` 上没有的事件（如 `on("nope.event")`），或 `on("nope.*")` 选不到任何事件的模块不再加载，报 `hooks module did not load: the $ build failed (...)`。此前静默接受（#1469、#1440）。
- 把 `$` 的 noun 当值使用（`const c = $.clock`），或把 `$` 本身赋值、传出、返回的模块加载时被拒绝，与官方 2.1.329 相同；`$` 和 `next` 不能被同名变量遮蔽（#1501、#1506）。
- 除 `engine.create` 外，hook 的第三个参数 `next` 改为和官方 2.1.329 一样按写法检查：把 `next` 传给 helper、放进数组或对象、读 `next.call` 等其他成员都可以；把 `next` 赋给另一个名字、从 `next` 解构出 `to`、用 computed key 或 `next?.to` 访问 `to`、把 `next.to` 当作值使用时，校验报错。`next.to` 最多两个参数，第二个参数必须是 `user`、`append`、`builtin`、`core` 之一的字符串字面量（#1507、#1505）。
- helper 里调用的 `next.to(e, "<tier>")` 不再计入 `nextTiers`，运行时被拒绝：`<plugin>: next.to("<tier>") refused: its hooks module does not spell next.to:<tier> in a literal the scan reads (host rule)`。要继续到某一层，在 hook 里直接写 `next.to(e, "<tier>")`（#1507、#1505）。
- user tier 的 plugin 在 `engine.create` 里移除任何 noun 都不加载（以前只拦 `telemetry`），报 `engine.create withheld $.<noun>, added by <provider>; it runs in the user tier ...`。`engine.create` 写法不合时在 `load` 阶段报 `hooks module did not load: engine.create failed (...)`（#1471、#1503、#1506）。
- `$.store` 改存 `<plugins>/store/<id>.json`，内容是 2 空格缩排的 JSON 对象，文件 `0600`、目录 `0700`。旧位置 `<plugins>/data/<id>/mod-store-<sha>.json` 在新文件不存在时照常读取，下次写入时搬到新位置。`$.store.keys()` 里形如数组下标的 key 排在最前并按数值排序（#1469、#1440）。
- `hooks.json` 写成 `{"modules":[]}` 判为非法：``hooks.json must have `hooks` (the hook matchers) or `modules` (hooks modules), or both``（#1455、#1438）。

#### 新功能

- Mods 运行时接入官方 2.1.329 的工具与 Agent 生命周期（`tool.offer`、`tool.judge`、`tool.run`、`agent.report`、`session.stop`）、`agent.call`、`agent.limits`、session 信息、通知、`prompt.paint`、`ui.place` 和主题 `theme.set` / `theme.clear`；2.1.329 的作者声明存为 `assets/mods-2.1.329.d.ts.txt` 供比对，生成的声明仍是 2.1.303。Shader 未实现，`wasm.compile` 只支持共享的 hooks Worker。对照方法见 `docs/guides/mods-329-probes.md`（#1422、#1408）。
- `claude plugin validate` 新增 Provides 列表、gating 行（`gating hook with/without .catch: …`）以及 `Hosts:`、`Hosts not read for:`、`Hosts not declared:` 三行；host 来自模块里的字面量 URL、`plugin.json` 的 `network.hosts` 和 stdio MCP server 声明的 network hosts。列出每个 `$.wasm.compile` 用到的 `.wasm` 文件（#1501、#1503、#1506）。
- 文件变化触发热重载后，向 plugin 发 `system/ui_log` 通知，如 `reloaded (1 hook: tool.call)`、`hooks.json changed — reloaded (modules: hooks/register.ts unchanged; 1 hook: tool.call)`；`/reload-plugins` 等显式重载不发（#1460、#1457）。

#### 修复

- 模块加载失败的报错改为 `<plugin>: hooks module did not load: <file>:<源码行>: <原因>`，行号是源码行号；写进 debug log 的 `[ERROR]`，不再打印到 stderr，四种输出格式一致。语法错误报 `<path> does not parse: <原因> (line L, column C)`（#1460、#1501、#1503）。
- `plugin validate` 的错误前缀改用 plugin 目录名并带上 hooks 模块路径，notes 排在 errors 和 warnings 之后；env 名或 state 引用不是字面量时用官方文案，没有插值的模板字符串算字面量；不在会话里运行时，其他插件的 state 键显示 `not checked (run validate in a session with them enabled)`（#1501、#1503、#1506）。
- `hooks.json` 缺失、JSON 非法或校验失败时保留已加载的模块，磁盘上改过的源码也不生效，报 `reload failed, the previous version stays loaded: ...`；一个 plugin 有多份 hooks 设置时逐份保留；`{"hooks":{}}` 卸载模块后继续监看 plugin 目录，改回后自动加载。整个 plugin 目录或入口模块被删除时保留已加载版本，不再报 `ENOENT`，重建后重新加载。Windows 上 plugin 根目录不再被监看过滤掉（#1455、#1456、#1460、#1438）。
- 冷启动时，判定 `plugin.register` 的模块先触发的那次临时建置不检查事件注册，提供事件的 plugin 排在后面时 consumer 不再被卸载；注册无效而没加载的模块不再拒绝其他 plugin，判定者尚未确认时先载入受判定的 plugin，全部加载后再判定（#1470、#1471、#1440）。
- `$.store`：旧位置的文件读不到时报 `store file <path> is unreadable (...)` 并且不写入，不再写出只含新数据的文件遮住旧数据；文件整份读取，不再有 16 MiB 上限；文件损坏时报 `<plugin>: store file <path> is malformed (the JSON is not an object)`（#1469、#1470）。
- `$.wasm.compile` 按写法追踪参数，保存 `.wasm` 文件时重载对应 Mod，使用 shared memory 的模块以 `HooksError` 拒绝（#1501）。
- Stop 之后、用户再输入之前，`prompt.submit` 返回 `{drop: "the session was stopped and nobody has sent input since"}`，不再抛错；Stop 时已排队的 plugin prompt 和 command 以 `the prompt was removed from the queue before it ran`、`the command was removed from the queue before it ran` 结束（#1501）。
- `agent.report`：非 auto 模式下失败或停止的 agent，review 为 `off`；前台 agent 因 API 错误结束时报为 failed。`agent.list` 每行带完整 AgentInfo 和任务类型；`agent.call` 运行 `AskUserQuestion`，指向 Workflow 工具、参数格式不对或 `signal` 为 `null` 时按官方文案拒绝；hook 之外发起的调用在 agent 的轮次被中断时继续运行（#1501）。
- hook 被跳过时用官方文案（`<plugin>: session.start hook skipped: threw ...`），并和官方一样分到 stderr 或 debug log；`$.tool.call` 的输入在扫描检查之前校验，`$.tool.check` 输入和 generator 形式错误用官方文案（#1506）。
- Mods 面板的 Select 展开时，一次到达的多字符输入留在 Select 里，不再漏到主输入框；软折行的续行行首不再多一个空格，跨行复制时补回（#1469）。

### 测试覆盖

- `src/services/mods/loader.test.ts`、`scanRefusal329.test.ts`、`methodPrototype329.test.ts`：noun 当值、`$` 绑定与遮蔽、`engine.create` 写法、`next` 写法与 tier 收集（#1501、#1503、#1506、#1507）。
- `src/services/mods/runtimeUnprovidedEvent.test.ts`：未知事件、冷启动临时建置、`plugin.register` 判定顺序、user tier 移除 noun（#1469、#1470、#1471）。
- `src/services/mods/session.test.ts`、`src/utils/plugins/pluginModules.test.ts`：hooks 设置缺失、非法、多份时保留旧版本，目录删除后重建，热重载通知文字（#1455、#1456、#1460）。
- `src/services/mods/hostOperations.test.ts`：`$.store` 新位置、格式、旧位置迁移和读不到时报错（#1469、#1470）。
- `src/services/mods/sessionStopInput329.test.ts`、`agentCallSignal.test.ts`、`agentsParity.test.ts`：Stop 后的 plugin 输入、`agent.call` 参数检查、`agent.report`（#1501）；`wasmCompile329.test.ts`、`wasmScan329.test.ts`：`wasm.compile` 的扫描、沙箱和调用（#1501）；`environment.test.ts`：运行时拒绝 helper 的 `next.to`（#1507）。
- `src/utils/plugins/validatePlugin.test.ts`、`pluginProvides.test.ts`、`src/cli/print.modsLog.test.ts`：validate 输出、Provides 与 Hosts、加载错误写入 debug log（#1503、#1506）。
- 对照：#1501 的 `$.wasm.compile` 17 组、`agent.call` 30 组探测与官方 2.1.329 一致；#1507 的 `next` 写法 117 例与官方一致。#1422 合入时 Mods 回归 3355 项通过。

## 2026-11-26 - Agent SDK 与 stream-json 输出跟进官方：refusal 重试一次、headless /clear 发 conversation_reset、前台 Bash 任务事件、init 与 result 新字段、system prompt 文件可与 flag 同用

### 变更内容

#### 需要用户处理的行为变化

- 回应中途遇到 `stop_reason: "refusal"` 时（`-p`、SDK、交互界面、子代理），不再直接以错误结束，而是和官方 2.1.329 一样重试一次：未执行的 `tool_use` 补 `Not run` / `Interrupted` 的错误结果，显示 `<模型>'s safeguards stopped the response above · continuing once with that noted`，再请求一次。之前 `result.is_error=true`、退出码 1；现在第二次成功时 `result.subtype=success`、`safety_stops=1`。设置 `CLAUDE_CODE_DISABLE_REFUSAL_RETRY`（任意非空值）关闭重试（#1458）。
- 最终仍然 refusal 时，错误文案从 `Claude Code is unable to respond to this request...` 改为官方的 `<模型>'s safeguards flagged this message (...)`，`category=cyber` 用 cyber 专用文案，末尾带 `Details`、`Request ID`、`Message ID`；stream-json 在错误前先发 `system/model_refusal_no_fallback`。按旧文案匹配的脚本需要更新（#1461）。
- stream-json 下 `/clear` 不再输出 `(no content)` 的 assistant 行，改为依次输出 `conversation_reset`、`background_tasks_changed`、新 session 的 `system/init` 和 `result`（`local_command: "clear"`、`total_cost_usd: 0`）。`/clear <name>` 不再发 `session_title_changed`，名称写进离开的那个 session。`/clear` 后费用和时长归零，交互界面的 `/cost` 也从 0 开始（#1463）。
- `disallowedTools` 现在也过滤 SDK MCP 工具和 `mcp_set_servers` 加入的工具：被禁用的工具不再出现在 `system/init` 的 `tools` 里，调用时得到 `No such tool available: ...`，`permission_denials` 里不再有记录。之前这些工具照常列出，调用时才以 `Permission to use ... has been denied.` 拒绝（#1429、#1424）。
- Workflow 里的 agent 不再各自发 `task_started` / `task_progress` / `task_notification`，进度改由 workflow 任务 `task_progress` 的 `workflow_progress` 行提供。按 agent 任务事件统计 workflow 进度的 host 需要改读这些行（#1506）。

#### 新功能

- `--system-prompt` 和 `--system-prompt-file` 可以同时使用：文件内容在前、flag 文字在后，中间空一行。之前报 `Error: Cannot use both --system-prompt and --system-prompt-file.` 并以 1 退出。`-p` 和交互模式都适用（#1429、#1424）。
- `system/init` 新增 `served_by_anthropic`（Anthropic API 且 base URL 未设置或为 `api.anthropic.com` 时为 `true`，`claude ssh` 子进程不带）、`ultrathink_available`、`ultrathink_typed_raises`（本 fork 固定 `false`）（#1486）。
- `stream_event` 带 `api_message_id`；设置了 thinking display（如 `--thinking-display summarized`）时，`message_start`、thinking 块的 `content_block_start`、`thinking_delta` 以及只有一个 thinking 块的 assistant 消息带 `thinking_display`（#1458、#1486、#1489）。
- `result` 新增 `safety_stops`、`api_error_type`、`api_error_code`、`ttft_stream_ms`、`time_to_request_ms`、`first_content_frame_ms`、`model_usage_since_last_result`、`usage.fallback_credit: null`，以及会话有 Agent 工具时的 `subagent_stats`（启动数、前后台、按类型、最大深度、完成、失败、被停止和被拒绝次数，`/clear` 和恢复会话后归零）。API 报错结束的 `result` 不再带 `ttft_ms`，并带 `terminal_reason: "api_error"`（#1458、#1461、#1486、#1489）。
- API 错误的 assistant 行另带 `is_api_error_message`、`api_error_status`、`api_error_type`、`api_error_code`；529 重试的 `api_retry.error` 为 `overloaded`；换到备用模型时发 `system/model_fallback`（`trigger`、`original_model`、`fallback_model`）（#1458、#1461）。
- 会话有名称时启动即发 `system/session_title_changed`，之后每次改名再发；空闲时的 `rename_session` 立即发出该事件，排在 `control_response` 之前，之前要等下一轮（#1458、#1459）。
- `-p` / SDK 下前台 Bash 命令运行超过 2 秒时发 `task_started`（`is_backgrounded: false`），结束时发 `task_notification`（`completed` / `failed` / `stopped`）；`run_in_background` 的 `task_started` 带 `is_backgrounded: true`；`background_tasks` 控制请求先发 `background_tasks_changed` 和 `task_updated`（`is_backgrounded: true`）再回 `control_response`；后台命令结束时 `task_notification` 排在 `background_tasks_changed` 之前（#1462）。
- Workflow 任务的 `task_progress` 带 `workflow_progress`（每个 agent 和阶段一行），task 事件带 `run_id`；workflow 结束时依次发 `task_updated`、`task_notification`、`background_tasks_changed`。后台子代理完成时 `task_notification` 带 `summary_is_report`，通过 SubagentHandback 交回的带 `handback` 和 `handback_report`（#1506）。
- UserPromptSubmit hook 返回的 `systemMessage` 在 `system/init` 之后作为 `system/informational` 发出（如 `UserPromptSubmit says: ups msg`），之前不发（#1482）。

#### 修复

- hook 的 `systemMessage` 有多行时每行都加 `<hook> says: ` 前缀，去掉 ANSI 码和不可见字符；之前只有第一行有前缀，转义序列原样输出（#1482）。
- Stop hook 连续阻止结束时，`stop-hook-error` 每轮只发一次，不再每次续跑都发；达到上限时另发 `stop-hook-block-cap` 通知（`priority: "high"`）（#1458）。
- stream-json 输入的 user 消息 `content` 为数字、布尔或对象时丢弃这条消息，`null` 或缺失当作空 prompt；之前以 `error_during_execution`（`e.at is not a function`）结束（#1429、#1424）。
- SDK `hooks` 回调超时或取消时，stderr 不再打印约 3.5 KB 的 `Error in hook callback` 和 `AbortError` 堆栈；回调自己抛出的错误照常打印（#1429、#1424）。
- refusal 重试说明里的 `refused_message_id` 经 DirectConnect 转发时不再被 schema 校验去掉（#1459）。

### 测试覆盖

- #1429：`src/main.systemPromptFile.test.ts`（两个参数合并、CRLF、空文件）、`src/cli/print.malformedUserContent.test.ts`（非法 `content`）、`src/cli/structuredIO.hookCallbackAbort.test.ts`（回调中止不打印、一般错误照常打印）、`src/cli/print.sdkMcpDenyRules.test.ts`（SDK MCP 和动态 MCP 工具的 deny rules），均在修复前失败；重建的 binary 在假 API 下与官方 2.1.329 对照了表中各场景，SDK-4 的交互模式用 tmux 驱动。
- #1458、#1459、#1461：`src/query.refusalRetry.test.ts`（重试一次、补 `Not run`、终局 refusal 事件与文案）、`src/query.test.ts`、`src/utils/hooks/execPromptHook.test.ts`、`src/services/api/errors.test.ts`、`src/utils/messages/mappers.test.ts`、`src/utils/queryHelpers.requestId.test.ts`、`src/cli/print.sdkControlRequests.test.ts`（空闲 `rename_session`）、`src/entrypoints/sdk/controlSchemas.refusal.test.ts`（schema 保留 `refused_message_id`）。与官方 2.1.329 并排比对 refusal、hook、标题、HTTP 400 至 529 错误等场景的 stream-json，tmux 下两次 refusal 后画面文案逐字相同。`api_message_id` 没有单测，只用 binary 确认。
- #1462：新增 `src/tasks/LocalShellTask/foregroundSdkEvents.test.ts`（3 例）；与官方并排比对前台、后台、失败、超时、interrupt、`background_tasks` 等 9 个情境的事件序列。
- #1463：`src/commands/clear/conversation.test.ts`（2 例）、`processSlashCommand.localError.test.ts`；`/clear`、`/clear <name>` 的事件顺序和字段与官方对照，tmux 下 `/cost` 归零。
- #1482：`src/utils/messages/mappers.test.ts` 补多行格式和 compaction 保留消息两例；UserPromptSubmit 和 PreToolUse 场景与官方输出一致。
- #1486、#1489：`src/utils/messages/systemInit.test.ts`、`src/services/api/claude-thinkingDisplay.test.ts`、`src/QueryEngine.result.test.ts`、`src/cost-tracker.sinceLastResult.test.ts`、`src/tools/AgentTool/subagentStats.test.ts`、`src/tasks/LocalAgentTask/LocalAgentTask.subagentStats.test.ts`，每个字段的测试在没有修复时失败。#1489 没有用重建的 binary 实测。
- #1506（SDK 部分）：`LocalAgentTask.workflowSdkEvents.test.ts`、`runWorkflow.test.ts`、`workflowNotifications.test.ts`、`agentReport.background.test.ts`、`agentReport.foreground.test.ts`；对照官方的 13 个 report 场景中 11 个一致，wf-complete 和 wf-fail 只差 start 行时机和 token 数。handback 只有单测，官方探针里没有 SubagentHandback 工具，无法对照。

## 2026-11-26 - Hooks 行为对齐、未信任文件夹、权限设置同步、回退模型接手不可重试错误与沙箱嵌套 user namespace

### 变更内容

#### 需要用户处理的行为变化

- 同一条 hook 同时写在 user、project、local 设置和 `--settings` 里时，以前每个来源各执行一次，现在只执行一次，用优先级最高的来源那份（`timeout` 不同时 project 优先于 user，`--settings` 优先于 local）。组织托管设置里的 hook 只在整个 matcher 完全相同（不看 JSON 键顺序）时才和其他来源合并，`matcher` 或 `timeout` 不同仍各执行一次。同官方 2.1.329。（#1428、#1426）
- 两个 marketplace 装了同名插件时，以前两份插件的 hook 都注册并执行，现在只注册先加载的那份，`--debug` 记 `Skipping duplicate hook registration for plugin "<名字>" from <来源> - already registered from another source`；托管设置 `enabledPlugins` 里为 `true` 的插件排在最前，会话中途修改托管设置也会重新加载插件 hook。（#1428、#1426）
- 未信任的文件夹在 `claude -p`、Agent SDK、`claude mcp list` 这些不显示信任框的入口里，以前照样载入文件夹自带的配置，现在和交互启动一样按是否信任过判断：`.claude/settings.local.json` 的 `enableAllProjectMcpServers` / `enabledMcpjsonServers` 不论是否被 git 跟踪都不生效（`mcp list` 显示 ``⏸ Pending approval (run `claude` to approve)``），项目和本地设置的 `extraKnownMarketplaces` 及 `--add-dir` 目录里的声明被跳过，项目和本地 agent frontmatter 里的 hook 不注册。需要这些配置的文件夹，先交互运行一次 `claude` 并选择信任。在主目录下 `.claude/settings.json` 就是用户设置，不受影响。（#1436、#1434）
- 信任框的第一项改为 `No, exit` 并默认选中，去掉编号；直接按 Enter 会退出（退出码 1），并提示 `Claude Code didn't start because this folder isn't trusted.` / `Run claude again and choose Yes, or run it in another folder.`。文件夹里有 `.mcp.json` 时多一行 `Trusting this folder loads .mcp.json here or above (MCP servers).`。同官方 2.1.329。（#1436、#1434）
- 主模型返回 404 时，assistant 消息的 `error` 字段由 `invalid_request` 改为 `model_not_found`（SDK 的枚举新增此值），按旧值判断的 SDK 程序需要更新。（#1468、#1427）

#### 新功能

- PreToolUse hook 可以返回 `"permissionDecision": "defer"`：在 `claude -p` 和 SDK 里、这一轮只有一个工具调用时，工具不执行，结果以 `stop_reason` / `terminal_reason` = `tool_deferred` 结束并带上 `deferred_tool_use`；之后 `claude -p --resume` / `--continue`（可以不带提示词）会让这次调用重新经过 PreToolUse 再执行，工具已不存在时结果是 `tool_deferred_unavailable`。交互会话和一轮多个工具调用时忽略 `defer`。同官方 2.1.329。（#1441、#1416）
- SDK `initialize` 登记的 callback hook 支持 matcher 上的 `onFailure: "block"`，回应带 `hook_on_failure_supported: true`；callback 失败时和 command / http hook 一样阻断工具。（#1441、#1425）
- command hook 的环境里新增 `CLAUDECODE=1`、`CLAUDE_CODE_SESSION_ID`、`CLAUDE_CODE_CHILD_SESSION=1`、`CLAUDE_CODE_SESSION_ATTENDED`（有人在场为 `1`，否则 `0`）、`CLAUDE_PID`，以及 `CLAUDE_CODE_CHILD_NOTES_DIR`（`<项目临时目录>/<会话 ID>/started`，各级目录 `0700`，路径上有符号链接时不设置）；打包 binary 内部的 `CLAUDE_CODE_BUILTIN_*` / `CLAUDE_CODE_EMBEDDED_*` 不再传给 hook。`CLAUDE_CODE_CHILD_NOTES_DIR` 只下发：官方用它在子会话和父会话之间传数据流记录，界面上没有对应行为；本 fork 没有这套记录，所以不写也不读这个目录。（#1479、#1500、#1472、#1509）
- PreModelSwitch / PostModelSwitch hook 的输入新增 `prompt_cache_warm`、`cache_ttl`、`estimated_cache_write_usd`、`pricing`（本 fork 只会是 `catalog` 或 `default`）。（#1491、#1472）
- 新增设置 `permissions.blockWritesOutsideWorkingDirectories`：任一设置来源为 `true` 时，Write、Edit、NotebookEdit 写工作目录以外的路径一律拒绝，权限模式（包括 Bypass）、allow 规则和 hook 的 allow 都不能解除，工作目录内的 Claude Code settings 文件也不能写；`/add-dir`、`--add-dir`、`permissions.additionalDirectories` 加入的目录仍可写，Bash 不受限制。同官方 2.1.329。（#1430、#1409）
- 新增设置 `permissions.denyInsteadOfPrompting`：只从 user 设置、`--settings` 和托管设置读取，开启后交互会话、子代理和 agent team 成员里本来要弹确认框的调用直接拒绝（PreToolUse hook 返回 `ask` 也一样），模型收到 `Permission for this tool use was denied. It requires approval, and this session has no approval surface — …`；开启时不向模型提供 AskUserQuestion、EnterPlanMode、ExitPlanMode。`-p --permission-prompts none` 的拒绝文案改为同一句。（#1430、#1410）
- 支持 `sandbox.allowNestedUserNamespaces`（仅 Linux / WSL）：设为 `true` 时允许沙箱里的命令自己建 user namespace，Chromium / Electron 的沙箱、嵌套 bubblewrap、`unshare` 可以运行，代价是移除代码执行隔离。只认 user、`--settings` 和托管设置里的 `true`，项目和本地设置的 `true` 被忽略、`false` 仍生效。同官方 2.1.329。（#1478、#1413）
- 支持环境变量 `CLAUDE_CODE_DISABLE_ULTRATHINK`：为真时关闭 `ultrathink` 关键词的高亮、`Effort set to high` 提示和 effort 附件。本 fork 默认构建没有打开 `ULTRATHINK` 功能，这个变量只在 `CLAUDE_CODE_RECOVER_FEATURES=ULTRATHINK` 构建时有作用。（#1477、#1414）
- 配置了 `--fallback-model` / `fallbackModel` 时，主模型返回无法重试的拒绝（400、422、非流式请求的 404）以前直接报错退出，现在换成备用模型回答，显示 `Switched to <备用> because <主模型> returned an error that could not be retried (…)`，`system/model_fallback` 的 `trigger` 为 `last_resort`（404 `not_found_error` 为 `model_not_found`）。401、403、407、413、429、prompt too long、额度不足、组织停用、billing、内容策略等换模型也无效的错误不触发。同官方 2.1.329。（#1468、#1427）

#### 修复

- SDK 的 PreToolUse callback hook 超时（不是用户中断）时，以前工具照常执行，现在不执行，模型收到 `PreToolUse hook did not respond before its timeout (host client may be unreachable). The tool call was not executed; …`。（#1441、#1425）
- 单次 `claude -p`（非 stream-json 输入）里 `asyncRewake` hook 以前在后台运行、结束后无人接收，现在同步等它跑完；在后台运行的 `asyncRewake` hook 以退出码 2 结束时，以前没有任何提示，现在显示 `Stop hook feedback` 并把输出交给模型。（#1441、#1491、#1472）
- `claude -p` 退出时取消还在运行的 `async` hook，以前只杀掉子进程，shell 会继续执行后面的命令（例如照样写出日志文件），现在先杀 shell 本身。（#1479、#1472）
- hook JSON 输出校验失败时，以前报 `JSON validation failed: Hook JSON output validation failed:\n  - : Invalid input` 且 `exit_code` 固定为 1，现在报 `Hook JSON output validation failed — <字段路径>: <原因>`，缺 `hookEventName`、PermissionRequest 的 `decision`、旧版顶层 `decision` 各有提示，`hook_response.exit_code` 是真实退出码，非零退出时附上 stderr；后面的 `Expected schema` 提示块补上 PermissionRequest、PostToolBatch、Stop / SubagentStop，去掉顶层 `permissionDecision`。（#1479、#1500、#1472）
- WorktreeCreate hook 成功但没给路径时，以前报 `WorktreeCreate hook failed: no successful output`，现在报 `hook succeeded but returned no worktree path (command: echo the path to stdout; http/callback: return hookSpecificOutput.worktreePath)`；配置了但一个都没运行时报 `hook is configured but did not run (workspace not trusted or matcher mismatch)`。（#1479、#1472）
- 被 UserPromptSubmit hook 阻止的提示词以前从输入框消失，现在放回输入框。（#1491、#1472）
- `/model` 和 `-p` 被 PreModelSwitch hook 阻止时显示 `Model switch to X was blocked by a PreModelSwitch hook: <原因>`，`ask` 判定在 `-p` 下附 `(run /model interactively to confirm)`；原因压成一行：去尾部空白、超过 2000 字符截断加 `…`、tab 换成空格、换行和控制字符及不可见格式字符换成 U+FFFD。（#1491、#1500、#1472）
- PreModelSwitch hook 的 `systemMessage` 和执行失败的提示以前被丢掉，现在逐行附在 `/model` 的结果或阻止原因后面；hook 返回 `allow` 时以前仍会因 prompt cache 仍热弹 `Switch model?` 确认，现在直接切换；`-p '/model x'` 以前不触发 PostModelSwitch，现在切换后运行（`source` 为 `command`），`additionalContext` 进入下一次请求。（#1515、#1472）
- 会话里还没有模型回复（只运行过本地命令）时，`/compact <指令>` 以前不触发 PreCompact，现在先运行 PreCompact（`custom_instructions` 为该指令）再报 `Not enough messages to compact.`，SDK 收到 `compacting` 和失败两条 status。（#1500、#1472）
- `disableAllHooks` 时 `/hooks` 的停用页改为标题 `Hooks`、副标题 `off · N hooks not running`（托管设置停用时为 `turned off by your organization`），正文与官方一致；交互权限确认的 Notification 消息固定为 `Claude needs your permission`；Elicitation hook 最后取消时，MCP server 收到 `{"action":"cancel","content":{}}`。（#1491、#1472）
- SDK `apply_flag_settings` 撤掉的 `--settings` 权限规则（以及托管设置的规则）以前一直留在会话里，现在重新载入时清空所有设置来源的规则再套用；`cliArg`、会话内和命令里的规则不受影响。（#1430、#1423）
- `~/.claude.json` 读取失败（`EIO`、`EACCES` 等，`ENOENT` 除外）时，以前保存会以默认值为基底把既有设置整份覆盖掉并报告成功；现在先重试一次，仍失败时以本进程已读到的设置为基底写回，没读到过或文件已被其他进程改过就不写。`claude mcp add` / `mcp remove` 的 user、local scope 在没保存时以非 0 退出，提示 `MCP server "<名字>" may not have been saved: … could not be read to confirm the change (…)`。（#1446、#1419）
- macOS 钥匙串可读不可写时，以前刷新 OAuth 令牌会照常发出刷新请求、作废旧令牌，新令牌只写进明文回退存储又被钥匙串旧条目遮住，其他会话只能重新登录；现在刷新前先确认能写：能删掉钥匙串旧条目就先把凭据搬到回退存储再刷新，不能就不发刷新令牌，同一令牌 60 秒内不再尝试。（#1476、#1420）
- 流式响应在还没有完整内容块之前断线时，以前直接改用非流式请求，现在用剩余重试次数重新流式请求并送出 `api_retry`，次数用完才走非流式回退；最终文案改为 `API Error: Connection to the API was lost (ECONNRESET). This is usually temporary — try again.`（`server_error`）。流里的 SSE `error` 事件不再当作断线重试和计费。`result.usage` 计入非流式回退和断线后重试的请求。（#1468、#1427）
- 同一 PR 的其他 API 修复：headless / SDK 中断时保留已流出的 assistant 文字；`CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1` 时不送 `thinking-token-count` beta；单轮对话的 prompt too long 直接报错，不先 compact；`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` 时不做 preconnect，也不做默认开启的网关模型发现（显式 `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` 仍请求）；本身就是 1M 上下文的模型不再带 `[1m]`；输出 token 上限续写时注入的 user 消息计入 `num_turns`；credit balance 的 400 不再去掉 tool search 重发。（#1468、#1427）

### 测试覆盖

- `src/utils/hooks.sourceScope.test.ts`、`src/services/tools/toolHooks.test.ts`：跨来源同一 hook 只执行一次且高优先级那份生效，托管与其他来源 matcher / `timeout` 不同时各执行一次；`src/utils/plugins/loadPluginHooks.duplicateName.test.ts`：同名插件只注册一份、托管 `enabledPlugins` 优先。
- `src/services/mcp/projectApproval.trust.test.ts`、`src/tools/AgentTool/runAgent.frontmatterHooksTrust.test.ts`、`src/utils/plugins/marketplaceManager.declared.test.ts`、`src/utils/plugins/pluginLoader.inPlaceTrust.test.ts`、`src/components/TrustDialog/TrustDialog.test.tsx`：未信任文件夹的 MCP 批准、agent hook、marketplace 声明与就地载入被跳过，信任框默认 `No, exit` 与退出文案。
- `src/query.deferredTool.test.ts`、`src/utils/conversationRecovery.deferredTool.test.ts`、`src/cli/structuredIO.hookCallback.test.ts`、`src/cli/print.initializeCapabilities.test.ts`：`defer` 的停止与恢复、SDK callback 超时不执行工具、`hook_on_failure_supported`。
- `src/utils/hooks.validation.test.ts`、`src/utils/hooks.worktreeCreate.test.ts`、`src/utils/hooks.env.test.ts`、`src/utils/ShellCommand.kill.test.ts`：校验文案与 `Expected schema` 提示块、WorktreeCreate 报错、hook 环境变量与 `CLAUDE_CODE_CHILD_NOTES_DIR`、取消 async hook 时先杀 shell（没有 `setsid` 的平台跳过 own-group 用例）。
- `src/components/hooks/HooksConfigMenu.layout.test.tsx`、`src/components/permissions/PermissionRequest.notification.test.ts`、`src/screens/REPL.submit.test.ts`、`src/utils/promptCacheFacts.test.ts`、`src/commands/model/modelNonInteractive.test.ts`、`src/utils/model/modelSwitchHooks.test.ts`、`src/commands/compact/compact.test.ts`：`/hooks` 停用页、Notification 文案、被阻止提示词回填、model switch 输入字段与阻断原因清洗、`/compact` 触发 PreCompact。
- `src/utils/permissions/permissions.syncRevokedRules.test.ts`、`src/utils/permissions/filesystem.blockWrites.test.ts`、`src/utils/permissions/permissions.denyInsteadOfPrompting.test.ts`、`src/cli/print.permissionPrompts.test.ts`：撤销规则、两个新权限设置及其与 hook、Mods `tool.check` 的交互。
- `src/utils/configReadErrorSave.test.ts`：单次 `EIO`、载入后持续 `EIO`、被其他进程改写后持续 `EIO`、从头读不到四种情况都不覆盖 `~/.claude.json`。
- `src/utils/auth.keychainReadOnly.test.ts`：钥匙串可读不可写时不发送刷新令牌、能删除旧条目时先迁移再刷新（假存储后端，未接触真实钥匙串）。
- `src/services/api/withRetry.test.ts`、`errors.test.ts`、`claude-model-contract.test.ts`、`src/query.test.ts`、`src/QueryEngine.result.test.ts`、`src/utils/toolSearch.test.ts`、`src/services/mods/turnStepStreamCut.test.ts` 等：`last_resort` 回退与排除的错误、断线重试次数与文案、usage 计数。
- `src/utils/sandbox/sandbox-adapter.test.ts`：`allowNestedUserNamespaces` 未设置时不传，user / `--settings` / 托管的 `true` 传给 runtime，项目和本地的 `true` 被忽略、`false` 生效。
- `src/utils/thinking.ultrathink.test.ts`：以 `--feature=ULTRATHINK` 子进程验证 `CLAUDE_CODE_DISABLE_ULTRATHINK` 为 `1` / `true` 时关闭，未设置和 `0` 时开启。

## 2026-11-26 - 插件新增 tag、configure、details、restore-set-aside、prune 子命令与依赖解析，MCP 作用域、输出与报错对齐官方，.mcp.json 回写保留原内容

### 变更内容

#### 需要用户处理的行为变化

- `claude plugin disable <插件>` 在还有已启用的插件依赖它时改为拒绝，退出码为 1，设置不变，并提示先停用依赖方或一起停用：`base is still required by child. Disable that plugin first, or disable everything together: claude plugin disable child@mk && claude plugin disable base@mk`。此前只给警告照样停用。`/plugin` 的 Installed 页同样拒绝，`disable --all` 不受影响；与官方 2.1.329 一致（#1453、#1438）。
- 在 `/plugin` 菜单里安装、启用 / 停用、卸载、改设置或增删 marketplace 后，关闭菜单时自动执行 `/reload-plugins`，不用再手动运行；Claude 正在回复时关闭，`/reload-plugins` 排到回复结束后执行并提示 `Plugin changes apply when the current response finishes (/reload-plugins is queued).`。Installed 页底部改为 `Changes apply when you close this menu`，reload 后 `Run /reload-plugins to activate` 通知会消失；菜单里没有改动时不 reload（#1454、#1438）。
- `/plugin` 的 Errors 页对插件错误按 `Enter` 不再直接卸载，先弹出 `Uninstall <name>?` 确认框，默认选中 `No, cancel`，按 `Esc` 也会取消（#1454、#1438）。

#### 新功能

- 新增 `claude plugin tag [path]`：校验 `plugin.json` 和列出这个插件的 `marketplace.json`（警告逐行列出，有错误就停止），确认版本是合法 semver、两处版本一致、工作区没有未提交改动、tag 不存在后，在 `HEAD` 创建带注释的 `<name>--v<version>` tag。选项 `--dry-run`、`-f/--force`、`-m <msg>`（`%s` 替换为版本号）、`--push`、`--remote <name>`（默认 `origin`，推送前检查 remote 名，不会被当成 git 选项）。此前报 `error: unknown command 'tag'`；文案与官方 2.1.329 一致（#1449、#1417）。
- 新增 `claude plugin configure <plugin>`：按完整 ID 列出插件 `userConfig` 里每个选项是否必填、是否敏感、是否已设置；`--json` 输出 `pluginId`、`displayName`、`schema`、`inputs`、`choices`、`configured`、`unconfigured`，不输出敏感值。`--values-stdin` 从标准输入读一个值全是字符串的 JSON 对象并保存（输入上限 256 KB，单个值上限 64 KB，不接受多行值和未声明的选项），按类型转换并检查范围、可选值和必填项，没写到的选项保留原值，成功时输出 `Configuration saved. Restart Claude Code to apply it.`。敏感值存进安全存储，其余写进用户设置的 `pluginConfigs`（#1450、#1417）。
- 新增 `claude plugin details <name>`：按 `name` 或 `name@marketplace` 查找已启用或已停用的插件，列出 Skills、Agents、Hooks、MCP servers、LSP servers，并给出 Always-on 和 On-invoke 的 token 成本与逐组件表格。有可用认证时用 `count_tokens` 计数，取不到时按字符数估算；manifest 指向插件目录外的路径和 `.mcpb` 不读取。找不到插件时退出码为 1（#1451、#1417）。
- 新增 `claude plugin restore-set-aside <plugin> [--discard]`：把用户设置 `pluginConfigs` 和安全存储里 `.set-aside/<stamp>/<plugin id>` 下被搁置的选项和密钥合并回这个插件 ID（现有值优先），`--discard` 则删除；没有搁置项时输出 `No options or secrets are set aside for <id>.` 且不改写设置文件。`claude plugin list` 发现搁置项时在末尾提示这个命令（#1452、#1417）。
- `claude plugin install` 会沿依赖插件 `plugin.json` 的 `dependencies` 逐层安装，此前只读 marketplace 条目里的依赖，依赖只写在 `plugin.json` 时插件装上后就加载失败。成功信息列出装上的依赖名，如 `(+ 1 dependency: base)`；找不到的依赖改为警告，不再让安装失败。作为依赖装上的插件在 `installed_plugins.json` 里记为 `auto: true`（#1453、#1438）。
- `claude plugin enable <插件>` 会连带启用已安装但被停用的依赖，输出 `(also enabled 1 dependency: base)`；依赖没有安装时启用失败（#1453、#1438）。
- 新增 `claude plugin prune`（别名 `autoremove`），选项 `--dry-run`、`-s <scope>`、`-y`：列出并移除不再被需要的自动安装依赖；输入或输出被管道、重定向时必须加 `-y`。`claude plugin uninstall` 新增 `--prune` 和 `-y`，卸载后有不再需要的自动安装依赖时提示 ``Run `claude plugin prune` to remove.``（#1453、#1417）。
- `/reload-plugins` 发现已启用插件缺少依赖时，把依赖装回声明方启用的范围并再重载一次，结果显示 `(+ 1 dependency: base) resolved`（#1453、#1438）。
- `claude mcp add-json <name> -` 从标准输入读取 JSON（上限 1 MiB）。标准输入为空、只有空白或是终端时报 `There is no JSON on stdin. Pipe it in, or pass it as the argument.`；设置了 `CLAUDE_CODE_CHILD_SESSION` 时拒绝从标准输入读。此前 `-` 被当成 JSON 解析，报 `Invalid configuration`；与官方 2.1.329 一致（#1447、#1418）。

#### 修复

- `claude mcp add -s project` 和 `claude mcp remove -s project` 回写 `.mcp.json` 时只增删目标条目：此前会把 `${VAR}` 展开成明文写回，并丢掉 `$schema` 等其他顶层键和本版本不认识 `type` 的条目，现在原样保留。`.mcp.json` 不是合法 JSON 或 `mcpServers` 不是对象时，此前回报成功并清空原内容，现在报 `.mcp.json is malformed (not valid JSON, or mcpServers is not an object)`，退出码为 1，不写文件；读文件出错（如 `EACCES`）时同样不写（#1445、#1444）。
- 用户配置和未批准的项目 `.mcp.json` 有同名 server 时，`mcp list`、`mcp get` 改为使用已批准的用户配置，不再显示 `Pending approval` 和 `Scope: Project config`；两边地址不同时诊断区新增 `[Conflicting scopes]` 说明和删除建议（#1439、#1432）。
- `claude mcp add -H` 回显 header 时把 `Authorization` 等凭据类 header 的值显示为 `[REDACTED]`，写进配置的仍是原值（#1439、#1432）。
- `claude mcp add-json` 拒绝 `sdk`、`sse-ide`、`ws-ide`、`claudeai-proxy` 类型（此前 `sdk` 会被写进配置）；配置不合法时指出字段和原因，如 `Invalid configuration: url: expected string, received undefined`，此前是 `Invalid configuration: : Invalid input`（#1439、#1432）。
- `mcp remove`、`mcp reset-project-choices`、URL 被当成 stdio 命令时的警告和 `mcp --help` 文案与官方 2.1.329 一致；`mcp get` 无参数的 stdio server 的 `Args:` 行不再带尾空格（#1439、#1432）。
- HTTP MCP server 返回 404 时报 `MCP endpoint not found at <origin>. Check the URL in your MCP config.`，返回 500 时报 `HTTP 500: Error POSTing to endpoint: <body>`（#1439、#1432）。
- `count_tokens` 失败或返回空时，MCP 工具结果改按字符数估算是否超过 `MAX_MCP_OUTPUT_TOKENS`，此前直接放行整段结果。只有一个 text 块的超大结果存成纯文本 `.txt`，提示写明字符数和行数以及长行的读取方式，此前存成 JSON 数组（#1439、#1432）。
- `ReadMcpResourceTool` 读到不存在的资源（-32002 或 invalid params）时不再标记为工具错误，改为返回 `Resource not found: <uri> — it may have been deleted or the URI is stale. Re-run ListMcpResourcesTool to refresh.`（#1439、#1432）。
- 按需加载、input schema 还没发给模型的 MCP 工具返回错误时，结果末尾附上它的 input schema（超过 10,000 字符时只说明用 `ToolSearch` 加载），每个工具只附一次（#1439、#1432）。
- `-p` 模式下，server 发出 `tools/list_changed` 后模型立刻调用新工具，此前报 `No such tool available`，现在等工具列表刷新完成再执行（#1439、#1432）。

### 测试覆盖

- `src/utils/plugins/pluginTag.test.ts`：tag 名与 `HEAD` 上的注释 tag；缺版本、非 semver、未提交改动被拒；与 marketplace 条目比对版本；非法 remote 名不推送且保留本地 tag；tag 名不是合法 git 引用名；带 BOM 的 `marketplace.json`；`status.showUntrackedFiles=no` 时仍能发现未跟踪文件。
- `src/utils/plugins/pluginConfigure.test.ts`：只接受字符串值的 JSON 对象；类型转换与空值不覆盖；拒绝不符合声明的值；`--json` 不输出敏感值；去掉插件提供文本里的控制字符。
- `src/utils/plugins/pluginDetails.test.ts`：组件清单、字符估算与 `count_tokens` 计数两种输出；空插件；不列出解析到 marketplace 之外的文件。
- `src/utils/plugins/pluginSetAside.test.ts`：选项与密钥（含每个 server 的密钥）还原时现有值优先；搁置的插件 ID 去重并忽略格式错误的键。`src/utils/settings/changeDetector.test.ts` 新增 updater 返回 `null` 时不改写设置文件。
- `src/utils/plugins/dependencyResolver.test.ts` 与 `src/services/plugins/pluginOperations.dependencies.test.ts`：安装后缀列出依赖名；按 `plugin.json` 安装依赖并标记 `auto`；被依赖的插件不能单独停用；启用时连带启用依赖；卸载后提示与 prune 移除；以名称安装后变回手动安装；reload 补装缺失依赖。
- `src/commands/plugin/PluginSettings.errorsTab.test.tsx`（以真实按键驱动）：Errors 页 Enter 先确认且默认 No；有改动时关闭菜单提交 `/reload-plugins`；回复进行中关闭时提示排队。`ManagePlugins.toggleFailure.test.tsx`：停用成功时切换即标记为有改动，底部提示改为 `Changes apply when you close this menu`，停用失败时不标记。
- `src/services/mcp/config.mcpjsonRewrite.test.ts`：添加时保留 `${VAR}`、其他键和未知类型条目；删除时其余内容不变；未知类型条目占用名字且可删除；非法 `.mcp.json` 不被改写；文件缺失或空白时新建；没有 `mcpServers` 时补上。
- `src/cli/handlers/mcp.addJsonStdin.test.ts`：`-` 读取管道里的 JSON；标准输入有问题时给出原因而不读取。
- `src/cli/handlers/mcp.messages.test.ts`、`mcp.get.test.ts`、`mcp.list.test.ts`：header 脱敏、URL 警告、`add-json` 拒绝宿主类型并指出非法字段、`remove` 指出范围、`reset-project-choices` 提示、同名 server 的范围选择与 `Args:` 尾空格。
- `src/services/mcp/client.httpStatus.test.ts`、`clientProtocol.test.ts`：404 与 500 的错误文案。`src/utils/mcpValidation.test.ts`：计数失败时退回字符估算。`src/tools/ReadMcpResourceTool/ReadMcpResourceTool.test.ts`、`UI.test.tsx`：资源不存在时返回提示而不是错误。`src/services/tools/toolExecution.test.ts`：未发送 schema 的工具报错附 schema；等待进行中的 `tools/list_changed` 刷新，调用被中止时不再等待。

## 2026-11-26 - 退出提示与恢复会话对齐官方、/tasks 重新打开已结束的子代理和排程任务、跨会话消息显示、Code Mode 的 Ctrl+E 与 REPL 结果隔离、子代理压缩不再重置主对话

### 变更内容

#### 需要用户处理的行为变化

- 不带 `--name` 启动的交互会话，名字改为启动目录名加两位随机十六进制，例如在 `alpha` 目录得到 `alpha-91`，同一目录开几个会话不再重名（和官方 2.1.329 相同）。此前直接用目录名 `alpha`。脚本或提示里按目录名给这类会话发 `SendMessage` 的，改用 `/peers` 列出的名字，或启动时用 `--name` 固定名字。`-p` 等非交互会话仍用目录名（#1504、#1502）。

#### 新功能

- 退出时的恢复提示带上可以安全重放的启动参数，例如 `claude --permission-mode acceptEdits --effort high --resume <id>`。`--resume`、`--continue`、`--name`、`--worktree` 这类选会话的参数不带；有值不能原样粘进 shell，或用了 `--agent-id`、`--messaging-socket-path` 这类只属于这个进程的参数时整串不带；含 `/` 或 `.` 的参数只在整条命令一行放得下时才带。此前一律是 `claude --resume <id>`（#1435、#1431）。
- 新增环境变量 `CLAUDE_CODE_RESUME_HINT_COMMAND`：值符合 `^\w[\w-]*$`（如 `myhost`）时，恢复提示变成 `myhost --resume <id>`；写成路径或含 `.` 时不生效。只改提示，不改恢复行为（#1435、#1415）。
- Code Mode 会话的恢复提示加 `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1 ` 前缀；Windows 上不加前缀，改为多打印一行 `This session resumes only with the environment variable CLAUDE_CODE_EXPERIMENTAL_CODE_MODE equal to 1`（#1435、#1431）。
- 在 worktree 里退出并保留 worktree 时，恢复提示带 `--worktree "<名字>"`，放不下时改用 `-w "<名字>" -r <id>`，再放不下就打印普通命令，前面加三行 `This session ran in a worktree` 等说明。worktree 已删除时不带（#1435、#1431）。
- `/tasks` 里 `Completed` 分组的子代理按 `Enter` 进入它的对话视图（记一行 `Viewing agent`），可以继续发消息。结束超过 30 秒、已经移出任务列表的子代理收在 `Earlier in this session (N)` 下，展开后按 `Enter` 打开；列表读本会话的 `subagents/agent-*.jsonl` 和 `.meta.json`，`--continue`、`--resume` 后同样可用，不列 teammate。每行显示类型或 `@名字`、`started …`、`last active …`，用户停止过的标 `stopped`，没有类型记录的标 `cannot be opened`（#1464、#1411）。
- `/tasks` 新增 `Scheduled` 分组（`CronCreate` 的任务和 `/loop` 唤醒，一次性任务显示 `Runs once in …`）和 `Goal` 分组，标题下多一段 `N scheduled task(s)`。在这两类行上按 `x` 先确认（`Stop this scheduled task?` / `Stop the goal?`，默认 `No, keep running`），确认后只停这一项，对话里记 `Stopped scheduled task: …` 或 `Goal cleared: …`；停 `/loop` 行会取消之后的唤醒。`durable: true` 的任务不列，和官方相同（#1464、#1412）。
- `/list-agents`（`/peers`）改为纯文本输出，`-p` 模式下也能用：第一行 `This session: <名字> [<ref>] (the name other sessions use to message it)`，下面按 `Subagents`、`Teammates`、`Other Claude sessions` 分组，每行是 `[状态]`、名字、类型或目录、`started …`；peer 字段里的转义序列和控制字符被去掉。此前是要按 Enter 或 Esc 关闭的对话框，也不列子代理和 teammate（#1504、#1502）。
- `SendMessage` 发给同机其他会话时，对话里显示一行 `“<预览>” → sent to <名字> — another Claude session on this machine`；`notify_when_idle` 订阅显示 `You will be told here when <名字> is next idle.`；空闲通知附对方最后一条回复的摘录 `«…»`，Claude 收到的文字含 `Its harness reports: «…»`。此前显示给模型的长句，60 列下占 5 到 7 行（#1504、#1502）。
- 收到其他会话的消息折成一行 `› Message from @<发送者>: <首行> (ctrl+o to expand)`，展开后是 `@ <发送者>❯` 和全文。此前是两行 `Peer · <发送者>` 加全文（#1504、#1502）。
- 后台子代理面板：选中某行时底部提示换成这一行能用的按键，例如 `↑/↓ to select`、`enter to view · x to stop`，已结束的是 `x to clear`；workflow 行同样能查看、停止或清除。被停止的子代理那一行图标为红色 `◯`，显示 `stopped · 2m 40s`，主对话记 `Agent "…" was stopped by user`；主会话那一行显示 `⏺`（#1506、#1408）。
- Code Mode 的全屏渲染（`CLAUDE_CODE_NO_FLICKER=1`）详细记录里，`Ctrl+E` 能显示和收起脚本源码。普通会话的全屏详细记录、记录搜索和一次性导出到回滚区的记录仍不响应（#1400、#1399）。

#### 修复

- 用 `-w` 启动、退出 worktree 后，在启动目录 `claude --resume <id>`（包括 `-p`）能找到这个会话；退出 worktree（保留或删除）时会话记录搬回启动目录。此前报 `No conversation found with session ID`。`-p` 模式的 `--continue`、`--resume` 也会回到会话所在的 worktree（#1435、#1431）。
- 会话里 `EnterWorktree` 后，会话记录和 `<sid>/` 目录（tool-results、subagents）随即搬到 worktree 对应的项目下并写一条 `{"type":"relocated"}`，`ExitWorktree` 时搬回。`--resume <id>` 回到 worktree 继续，在启动目录 `--continue` 会开新会话，和官方相同。目标已存在时原文件另存为 `.superseded-<ts>`，跨设备时复制后删除，失败时还原，记录不丢（#1487、#1431）。
- `/cd` 切换目录后会话记录也搬到新目录，从新目录 `claude -c` 能接上。搬移失败时照常切换，记录留在原处（#1490、#1431）。
- 恢复后再退出，会话记录里不再重复追加内容相同的 `worktree-state` 和 `relocated`。此前测试场景里累积了 6 条 `relocated`（#1490、#1431）。
- 上次退出时没拿到结果的工具调用，恢复后补一条出错的 `tool_result`，文案和官方相同（`[Tool call interrupted: the session ended before this call's result was recorded, so its outcome is unknown. …]`），界面显示 `Interrupted · What should Claude do instead?`。已有真实结果的调用不补（#1435、#1431）。
- 恢复工具调用中断的会话时，只有设了 `CLAUDE_CODE_RESUME_INTERRUPTED_TURN` 自动续跑才在历史里加 `Continue from where you left off.`；没设时中断的结果后面直接是 `No response requested.` 和你的下一条输入，和官方相同（#1480、#1431）。
- 折叠显示的 shell 和 MCP 调用里，没有结果的不再算进 `Ran N shell commands`，改写 `no result recorded for N call(s)`，例如 `Ran 1 shell command, no result recorded for 2 other calls`，也不再逐条显示 Interrupted 行；被权限规则、自动模式或你拒绝而没运行的写 `did not run N call(s)`，例如 `Ran 2 shell commands, did not run 1 other call`（#1487、#1490、#1431）。
- 用户停止的子代理，你在它的对话视图发消息或通过 SDK `send_task_message` 发消息就能恢复，`.meta.json` 里的 `stoppedByUser` 同时清除，之后 Claude 的 `SendMessage` 也能照常续跑。恢复前 Claude 的 `SendMessage` 仍被拒绝，文案改为官方的 `was stopped and was not resumed` / `was stopped and won't be resumed`。此前你自己发消息也被拒绝，提示 `was stopped by the user`（#1467、#1466）。
- `/tasks` 里按 `x` 停止子代理算作用户停止，和底部面板一致（#1464、#1411）。
- 从 `Earlier in this session` 打开 fork 技能启动的子代理后能发消息续跑，按原技能的权限范围；技能身份和权限记录对不上时标 `cannot be opened`。此前续跑必定失败（`no matching forked-skill provenance witness`）（#1465、#1411）。
- 只有一个任务时 `/tasks` 直接进入详情，按 `←` 回到清单（能看到 `Earlier in this session`），不再直接关闭对话框（#1465、#1411）。
- 会话启动后 `/peers` 马上显示 `[idle]` 等状态。此前头 30 秒左右显示 `[unknown]`（#1504、#1502）。
- 模型调用 `ListAgents` 的结果不再在对话里渲染成一整块列表，模型收到的文字补上每个会话的状态（#1504、#1502）。
- 切入、切出子代理视图时重绘一次画面，不再留下残影（#1506、#1408）。
- `/clear` 和 `/resume` 换到另一个会话时，旧对话里排队的 REPL 结果和状态事件直接丢弃，之后才结束的脚本也不会把结果送进新对话（#1401）。
- `/rewind` 或 SDK `rewind_conversation` 回退之后，被回退的那几轮里还在跑的 REPL 脚本照样跑完，但结果和迟到的输出不再进入对话；回退点之前的脚本不受影响。此前这些结果会在下一轮或 `Poll` 里出现（#1475、#1473）。
- Code Mode 里按 `Ctrl+E` 显示源码后马上搜索，能搜到刚显示的源码。此前搜索索引可能还是旧的，搜不到（#1481、#1400）。
- 子代理自动压缩不再重置主对话的状态：服务端顾问被拒绝的记录、microcompact 记录、自动模式分类器的批准、beta 标识追踪都保留，主对话继续由本地 advisor 回答；主对话压缩和 `/clear` 仍会重置。转到后台的主会话压缩时也保留自己的 beta 标识和顾问。此前子代理一压缩，主对话下一次请求又带上服务端顾问，多一次被拒绝再重发（#1406、#1404）。
- Codex 式压缩按消息的来源记录判断是不是 `!` 命令或本地斜杠命令的输出，你在提示里引用 `<bash-stdout>` 这类标签时，这条提示照常保留；没有来源记录的旧会话，只有整条就是完整的命令输出块时才排除。空白消息不保留，每条保留的消息至少按 1 个 token 计入预算（#1407、#1403）。
- 在 IDE 的 diff 里接受或保存后，文件保留原来的末尾换行和 UTF-8 BOM。此前 `Write` 接受或保存会把 `new\n` 写成 `new`，`Edit` 保存会删掉 BOM。IDE 交回 CRLF 文本的情况没有处理（#1474、#1421）。
- 在 Bun 下，主题文件被原子替换（写临时文件再改名）后，即使大小和修改时间都没变，配色也会刷新。没有增加新的轮询（#1405、#1402）。

### 测试覆盖

- `src/utils/resumeHint.test.ts`、`src/utils/worktree.resumeHint.test.ts`：launcher 命令、重放的启动参数、Code Mode 前缀、`--worktree "<名字>"` 和窄终端下的回退（#1435）。
- `src/utils/sessionStorage.worktree.test.ts`：worktree 会话从启动目录恢复，EnterWorktree 和再次进入时搬移会话记录，恢复后不重复追加 `worktree-state` / `relocated`，`/cd` 搬移（#1435、#1487、#1490）。`src/cli/print.resumeWorktree.test.ts`：`-p` 的 `--continue` / `--resume` 回到 worktree（#1435）。
- `src/utils/conversationRecovery.interruptedToolUse.test.ts`：给中断的 `tool_use` 补出错结果；不自动续跑时没有合成的继续提示，自动续跑时仍有续跑消息和 sentinel（#1435、#1480）。`src/components/messages/UserToolResultMessage/UserToolErrorMessage.interrupted.test.tsx`：显示 `Interrupted · What should Claude do instead?`（#1435）。
- `src/components/messages/CollapsedReadSearchContent.noResult.test.tsx`：折叠组里的 `no result recorded for N call(s)` 和 `did not run N call(s)`（#1487、#1490）。
- `src/components/tasks/BackgroundTasksDialog.rows.test.tsx`：重新打开已完成的子代理、`Earlier in this session`、`Scheduled` / `Goal` 分组和停止确认、fork 技能子代理带回技能名、单任务详情按 `←` 回到清单（#1464、#1465）。
- `src/tools/SendMessageTool/SendMessageTool.cancel.test.ts`、`src/tasks/deliverTaskMessage.test.ts`、`src/cli/print.sdkControlRequests.test.ts`：用户消息和 SDK `send_task_message` 恢复用户停止的子代理并清除标记，模型 `SendMessage` 在此之前仍被拒绝（#1467）。
- `src/tools/ListAgentsTool/ListAgentsTool.test.ts`、`src/tools/SendMessageTool/SendMessageTool.test.ts`、`src/components/messages/UserCrossSessionMessage.test.tsx`、`src/components/messages/UserAgentMessage.test.tsx`、`src/utils/peerNotices.test.ts`、`src/utils/concurrentSessions.activity.test.ts`、`src/utils/udsMessaging.test.ts`、`src/utils/messages.promptModes.test.ts`：`/list-agents` 文本、SendMessage 和订阅的显示、空闲通知摘录、接收端折叠、注册前上报的状态、派生会话名（#1504）。
- `src/components/CoordinatorAgentStatus.test.ts`、`src/components/CoordinatorAgentStatus.layout.test.tsx`、`src/components/CoordinatorAgentStatusRows.teammates.test.ts`、`src/components/PromptInput/PromptInput.footerClose.test.ts`：面板的停止行、主会话行、选中提示（#1506）。
- `src/tools/REPLTool/ScriptSourceRow.test.tsx`、`src/components/Messages.transcriptShowAll.test.tsx`、`src/components/VirtualMessageList.search.test.tsx`：全屏 Code Mode 记录的 `Ctrl+E`，普通全屏记录和搜索不受影响（#1400）。
- `src/tools/REPLTool/sessions.test.ts`、`src/tools/REPLTool/asyncLane.test.ts`、`src/screens/REPL.submit.test.ts`：`/clear`、`/resume` 后丢弃排队和迟到的 REPL 事件（#1401）；交互 `/rewind` 和 SDK `rewind_conversation` 丢弃被回退调用的结果和已入队的结果（#1475）。
- `src/services/compact/postCompactCleanup.test.ts`、`src/query.localAdvisor.test.ts`、`src/services/compact/autoCompact.classifierOverflow.test.ts`：子代理压缩不重置主对话的 microcompact、分类器批准、beta 追踪和顾问被拒绝的记录，主对话压缩仍重置（#1406）。
- `src/services/compact/codexCompact.test.ts`：引用标签的提示被保留、旧会话只排除完整的命令输出块、保留消息至少计 1 个 token（#1407）。
- `src/hooks/useDiffInIDE.test.ts`：`Write` / `Edit` × 接受 / 保存 × 有无 BOM × 有无末尾换行共 16 种，按字节比对写入结果，另测中间行编辑和在编辑器里增删末尾换行（#1474）。
- `src/utils/customThemes.test.ts`：Bun 下原子替换主题文件后配色重新加载（#1405）。

#### 测试

- `bunfig.toml` 的 `[test] preload` 加载 `src/testSetup.ts`，没有凭据变量时设一个占位 `ANTHROPIC_API_KEY`（`src/testSetup.test.ts` 验证）；`src/cli/update.test.ts`、`src/services/plugins/pluginOperations.test.ts` 跑完后还原被 `mock.module` 替换的模块，`src/utils/plugins/pluginModules.test.ts` 还原设置；`PromptInputQueuedCommands`、`use-program-status`、`ModsPane` 的测试去掉 `TMUX` / `STY` 或指定终端，在 tmux 里运行也能通过（#1437、#1433）。
- `src/tools/REPLTool/asyncLane.test.ts`：`running()` 用例按 `REPL_ASYNC_WALL_CAP_MS` 转后台，固定延迟改为等到条件满足，慢机器上不再偶发失败（#1481、#1483）。
- `src/tools/REPLTool/spliceWait.test.ts`、`src/tools/REPLTool/executor/host.test.ts`、`src/services/mods/processSpawn.test.ts`、`src/commands/bridge/bridge.failedDialog.test.tsx`：慢机器上偶发失败的时序断言改为只依赖要测的计时器，对话框测试等对话框和焦点出现再按键；`processSpawn` 的临时目录取实际路径，macOS 的 `/var` 和 `/private/var` 不再对不上（#1485）。
- `src/components/messages/UserAgentNotificationMessage.test.tsx` 的预期改用 `BLACK_CIRCLE`（darwin 上是 `⏺`），macOS 上不再失败；`src/cli/print.malformedUserContent.test.ts`、`src/cli/print.sdkSystemPrompt.test.ts` mock `countMessagesTokensWithAPI` 返回 null，`get_context_usage` 改用本地估算，不再真的请求 count_tokens API，设了不响应的代理时不会超时（#1488）。

## 2026-11-26 - claude web 刷新后的最后一轮与排队消息、断线撤下确认框、取消封存、主题沿用 CLI 并在打印与 Mermaid 下一致、动效开关、favicon

### 变更内容

#### 需要用户处理的行为变化

- claude web 的外观在这个浏览器里没选过时，改为沿用 CLI 的 `/theme`：`light` 开头的主题为浅色，`dark` 开头的为深色，`auto` 和自定义主题跟随系统。CLI 没改过主题时取默认值 `dark`，所以之前跟随系统显示浅色的页面会变成深色；想跟随系统，在设置 → 常规 → 外观选“跟随系统”，或在终端 `/theme` 选 auto。已经在页面里选过外观的不受影响。`/api/info` 新增 `theme` 字段，最后一次读到的值缓存在 localStorage 的 `claude-web-cli-theme`（#1495、#1494）。

#### 新功能

- claude web 的会话和项目可以取消封存：在侧栏搜索结果里右键已封存的会话，菜单里的“封存”换成“取消封存”（`A`）；已封存的项目在搜索时列在“项目”段，点击或右键只有“取消封存”。服务端新增 `GET /api/projects?archived=1` 和 `POST /api/projects/:id/unarchive`。此前封存后没有入口恢复（#1443、#1442）。
- claude web 设置 → 常规新增“动效”：“跟随系统”或“减少”，存在 localStorage 的 `claude-web-motion`。选“减少”后根元素带 `data-motion="reduce"`，运行中的圆点、转圈和加载闪光停下来，和系统打开减少动态效果时一样（#1495、#1494）。
- claude web 的浏览器标签页和书签有了图标 `/favicon.svg`：侧边栏的像素蟹放在圆角方块上，系统为浅色时是 `#faf9f5` 底，深色时是 `#1f1d1a` 底。此前显示浏览器默认的空白图标（#1499、#1498）。
- 桌面应用里，网页的外观设置在页面载入和切换时调用 `window.claudeDesktop.setTheme(theme)`，窗口原生外观随之变化；浏览器里没有这个对象，不受影响（#1495）。

#### 修复

- claude web 回合刚结束就刷新页面，最后一轮不再丢失：服务端保留主对话最近 5 秒的消息，页面重新连上时补发。修复前 6 次刷新有 3 次看不到最后一轮，修复后 6 次都显示且只显示一次（#1443、#1442）。
- claude web 回合进行中排队的消息，刷新页面后仍显示为“排队中”，轮到时各显示一次。此前刷新后排队消息消失，回合结束后变成普通气泡。多条排队消息合并成一次提问（`"B\nC"`）与官方 2.1.329 相同，未改动（#1443、#1442）。
- claude web 会话断开连接（网络中断、服务重启、被别的标签页占用）时，还没回答的确认框立刻撤下，重新连上后服务端再弹出一张，回答后命令照常执行。此前断线后卡片还能点，显示已允许但命令没有执行，重连后又多一张（#1443、#1442）。
- claude web 新会话收到第一条回复后，侧栏不再短暂显示空名的目录和 UUID 标题（#1443、#1442）。
- claude web 起始页附 0 字节文件时会话能正常开始。此前上传返回 411 `Content-Length required`，会话起不来，还留下一个侧栏看不到的会话进程；现在附件准备失败时也会停掉已经建立的会话。上传只拒绝缺少、不是整数或为负数的 `Content-Length`（#1443、#1442）。
- claude web 删除会话时一并删除 `~/.claude/web/uploads/<session id>/`，此前上传目录会残留。“从这里分支”出来的会话带走一份自己的上传文件，消息里的上传路径改写成新目录，删除原会话不影响它；复制失败时不建立分支（#1443、#1442）。
- claude web 刷新后服务端重发的 teammate 消息不再重复显示（#1443、#1442）。
- claude web 服务端对带合法登录 cookie、不带 Origin 的 `HEAD` 请求与 `GET` 一样放行，返回 200，不再返回 403（#1443、#1442）。
- claude web 回复刚结束就封存或取消封存，侧栏的行不再“弹回来”：回复结束时页面会读两次 `/api/sidebar`，如果读到的是封存之前的清单，现在丢掉这份重新读取，不再用旧的 `archived` 状态覆盖。这也是 web e2e “starts with an empty attachment, unarchives…” 在 CI 上偶发失败的原因（#1484）。
- claude web 的 Mod 终端颜色（`--mod-*`）跟随配色和浅色 / 深色：clay 和 mono 各有浅深两组，default 与之前相同。此前三个配色的 Mod 颜色都一样，深色模式下输入框里 Mod 的装饰还用浅色值（例如 red 是 `rgb(209, 36, 47)`）；现在输入框和 Mod 面板里的颜色一致，例如 clay 深色下 red 是 `rgb(236, 138, 111)`（#1493、#1492）。
- claude web 在深色外观或 clay、mono 配色下打印时一律白底黑字，代码高亮用浅色，权限模式和 channel 标记用浅色值。此前深色下打印带深色底（#1495、#1494）。
- claude web 深色外观下打印，Mermaid 图换成浅色版本（深色连线、浅色节点）；深色页面另外画一份浅色版，只在打印时显示，屏幕上仍是深色版。此前打印出来是深底浅字、浅灰连线，在白纸上很淡（#1497、#1496）。
- claude web 的 Mermaid 图按页面当前的浅色 / 深色绘制（页面没指定时按系统），切换外观时重画；多张图逐张绘制，不会因为 Mermaid 的全局主题设置互相干扰。此前 Mermaid 不看页面主题，切换后不重画（#1495、#1497）。
- claude web 切换浅色 / 深色时，正在显示的 MCP App 收到 `ui/notifications/host-context-changed`（`{ theme }`）；只在 MCP App 初始化完成后发送，初始化期间变化的会补发（#1495、#1494）。
- claude web 刷新时首屏就按保存的外观、配色和动效上色，不再先闪一下 Clay 浅色：新增 `web/public/theme-init.js`，在 `<head>` 里于 React 之前同步执行，符合 CSP `script-src 'self'`（#1495、#1494）。
- claude web 的对比度：选中态、账号头像和 channel 标记的文字改用 `--surface` 颜色；权限模式（`--perm-edit`、`--perm-plan`、`--perm-auto`）和 channel（`--chan`）各有浅深两组颜色；队友头像和状态符号的颜色对应到 Mod 终端色，不再写死。三个配色在浅深两种外观下，头像文字对比度最低 4.87:1、状态符号（`--glyph`）最低 3.64:1（#1495、#1494）。

### 测试覆盖

- `src/server/server.test.ts`：回合刚结束时连上的客户端收到这一轮的消息；回合中连上的客户端收到仍在排队的提示（#1443）。
- `src/web/webServer.test.ts`：0 字节上传能保存，删除会话时删除它的上传目录；带 cookie、无 Origin 的 `HEAD` 与 `GET` 一样返回（#1443）；`cliWebTheme` 把 `light`、`light-daltonized`、`light-ansi` 映射为 light，`dark*` 为 dark，`auto`、`custom:*` 和未设置为 system，`/api/info` 返回 `theme`（#1495）。
- `src/web/history.test.ts`：分支会话复制上传文件，删除原会话后仍在；复制失败时不分支（#1443）。
- `web/src/store.test.ts`：会话失去连接时清空确认框；侧栏清单没有目录和标题时保留本标签页建立会话时的值（#1443）。`web/src/protocol.test.ts`：刷新后服务端重发的排队消息只取回一次，teammate 消息只显示一次（#1443）。
- `src/web/web.binary.test.ts`：新增两个 E2E，覆盖刷新后的排队消息和刚结束的回合，以及空附件、取消封存、删除会话清理上传、断线与服务重启后的确认框（#1443）；Markdown 用例在 Mermaid 图画好后切到深色并模拟打印，检查深色版隐藏、浅色版显示且节点填色为 `rgb(236, 236, 255)`（#1497）。
- `web/src/components/Mods.test.ts` 通过；Mod 颜色和主题的对比度、打印和首次绘制在 headless Chrome 中按 3 配色 × 浅色 / 深色 / 跟随系统读 computed style 验证（#1493、#1495）。`bun run build:web` 确认 `assets.json` 含 `/favicon.svg`（`image/svg+xml`）和 `theme-init.js`（#1499、#1495）。

## 2026-11-22 - 桌面应用（Electron，实验性）

### 变更内容

#### 新功能

- 新增 `desktop/` 子项目：用 Electron 和 electron-builder 把 claude web 打包成 Windows（NSIS）、macOS（dmg、zip）和 Linux（AppImage、deb）桌面应用。应用内带一份 `claude` binary，启动时运行 `claude web --stdio`，窗口里就是 claude web 的界面。安装包未签名，macOS 首次打开需要右键选“打开”。用法见 `desktop/README.md`。
- 新增隐藏参数 `claude web --stdio`：不监听端口，HTTP 请求和会话 WebSocket 以 JSON 行的形式走 stdin/stdout，stdin 关闭时退出。只有启动它的进程能通过管道访问，因此不检查登录 cookie，Host 和 Origin 仍然检查；不写 `server.json`，也不检查是否已有 claude web 在运行。
- 网页界面在桌面应用里通过 preload 暴露的 `window.claudeDesktop` 打开会话连接，在浏览器里仍用 WebSocket。Chromium 转给自定义协议的请求不带 Origin，应用按发起请求的 frame 补上：页面自己的 fetch 带 `claude-app://app`，预览页面等其他 frame 带它们自己的 Origin，表单提交等导航不带，服务端照常拒绝后两种的写请求。
- 桌面应用的原生外观（标题栏、菜单、滚动条）跟随网页界面的浅深色设置：页面载入和切换时调用 preload 的 `window.claudeDesktop.setTheme(mode)`（`system`、`light`、`dark`，其他值忽略），应用只接受 `claude-app://app` 主框架的调用，设置 `nativeTheme.themeSource` 并存入 userData 的 `appearance.json`，启动时在建窗口前读回，文件缺失或损坏时按 `system`。窗口背景色按当前深浅色取 clay 配色的背景（浅色 `#faf9f5`、深色 `#1f1d1a`），页面载入前不再闪白。
- 根目录 Makefile 新增桌面应用的构建命令：`make desktop` 先 `make build` 再用 electron-builder 打出本平台的安装包（`desktop/release/`）；`make desktop-package` 用已构建的 binary 打包，`make desktop-start`、`make desktop-test`、`make desktop-e2e`（Linux 无显示时用 xvfb-run）分别启动、测试和端到端检查，`make clean-desktop` 删除 `desktop/sidecar/` 与 `desktop/release/`。默认用 `./built-claude`，`DESKTOP_SIDECAR` 可指定其他 binary。
- 桌面应用有了自己的图标：陶土色（`#e28b6b`→`#c8623f`）圆角方块上的米白像素蟹，与网页侧边栏的 Clawd 同形。`desktop/build/icon.png`（1024×1024，源文件 `icon.svg`）由 electron-builder 生成 macOS 的 `icon.icns` 与 Windows 的 `.ico`，Linux 直接使用 PNG。

#### CI

- 新增 `.github/workflows/desktop.yml`：手动触发，或 PR 改动 `desktop/**` 时运行；在 Linux x64、Linux arm64、macOS、Windows 上构建 binary、跑 `desktop/` 的测试、用 electron-builder 打包，安装包作为 artifact 上传，不创建 Release。

### 测试覆盖

- `src/web/webServer.test.ts` 新增 `claude web over stdio`：页面不需要 cookie、非帧输出被忽略、`/api/info` 返回 `local: true`；错误的 Host、缺少或外来的 Origin 返回 403；外来 Origin 的会话连接被拒绝，同一会话的第二个连接被拒绝，应用关闭连接后可以重新连接。
- `desktop/sidecar.test.js` 用真实的 `stdioTransport` 跑一个假服务端：帧前缀和 Host 与服务端一致；请求、请求体、查询串和 204 响应的转发；页面 Origin 换成服务端的 Origin，其他 Origin 原样转发；会话连接双向收发和两端关闭；停止时关闭管道，未完成的连接以 1006 关闭，之后的请求失败。
- `desktop/theme.test.js`：读回保存的主题，文件缺失、损坏或值不合法时为 `system`；写入后能读回且不留下临时文件；只接受页面的三种模式；背景色与页面一致。
- `desktop/e2e.mjs`（`bun run e2e`，`desktop.yml` 在四个平台上运行，Linux 用 xvfb）：用临时配置目录打开应用，检查页面渲染、页面能新建会话、会话连接能打开和关闭；Mod 的 Client 在 `/mods-frame` 的 Worker 里运行并画出内容；MCP App 在 `/mcp-app-frame` 里以 opaque origin 运行；控制台没有报错；Claude 登录按 `Account.tsx` 的方式先开空白窗口再指向登录页，登录页交给系统浏览器且不留下窗口，格式错误的授权码返回 400，取消返回 204，取消后提交返回 409；MCP 服务登录（`about:blank`）和 MCP App 的 noopener 链接交给系统浏览器；MCP App 读不到应用 API、父页面和 `window.claudeDesktop`；本地预览页面发出的 no-cors fetch 和表单 POST 被服务端拒绝；页面调用 `setTheme('dark')` 后 `nativeTheme` 变为深色并保存，不合法的值被忽略，`setTheme('system')` 后恢复。
- macOS 上手动验证（Electron 45.4.1，`make build` 的 binary）：页面加载，控制台没有 CSP 报错；新建会话发消息收到回复；sidecar 不监听任何 TCP 端口；从预览 iframe 发出的 no-cors fetch 和表单 POST 被服务端以 403 拒绝。Claude 登录进行中，sidecar 为 OAuth 回调监听 `localhost` 上的一个临时端口（与命令行 `/login` 相同），取消后关闭。

## 2026-11-19 - v2.1.298 - Code Mode 与 Advisor（实验性）、客户端版本号可配置、OpenAI ultra effort 原样发送、拒绝规则对符号链接本身生效、Codex 式压缩只保留用户消息、启动输入卡顿与长历史 /clear 修复

### 版本状态

- 发布候选：`dev` 合并到 `master` 后打 tag `v2.1.298`。本条目汇总 `v2.1.297` tag（master `6cb1620`）之后至 PR #1396 的全部变更；`Makefile VERSION`、README 与构建文档的发布版本同步为 `2.1.298`，`package.json` 保持 `0.0.0-dev`。版本号与官方版本号无对应关系（本轮移植对照官方 2.1.325，默认客户端版本号与官方 2.1.327 一致）。

### 关联提交

- PR 合并提交（`git log --first-parent v2.1.297..dev`）：#1362 Codex 式压缩只保留用户消息；#1361 Bun 下设置、主题与 cron 文件改为轮询，启动后输入不再卡顿；#1363 Code Mode（实验性）；#1359 ChatGPT Credits；#1360 长历史 `/clear`、`/new` 后的视口；#1366 上一轮未发布条目、发布验收与门禁 driver 修复；#1367 PTY 证据测试的临时目录；#1368 `query.mods` 测试隔离；#1374 单测 CI 补跑顶层测试文件；#1381 慢 CI 上的时间上限；#1380 子 agent 消息不再显示原始 XML；#1378 Terminal 交互输入授权；#1375 Advisor 顾问模型（实验性）；#1385 自定义主题 watch 测试；#1387 claude web 恢复会话；#1386 Code Mode 测试；#1390 网关模型缓存无法校验；#1391 本地 advisor（实验性）；#1364 Remote Control 失败处理；#1393 Advisor 改为显式开关、失败后退回本地；#1395 客户端版本号可配置，同时带 OpenAI `ultra` 原样发送与 Bash 拒绝规则修复；#1396 PowerShell 拒绝规则修复。
- 随 PR 合入的其他提交：#1366 的 `c78cf77d` 只有开始时已被中断的一轮才记为中断请求（修正 #1363），`925706fb`、`1c61efff`、`b18d6663`、`b0158ce4`、`ff220c56`、`54044dc5`、`885ee635`、`45d27605`、`fcb3aa8a` 发布门禁；#1395 的 `886d4161`、`5d3653de`、`38fc1848` 是 `versionNumber` 本身和它的测试，`c6f5ca47` OpenAI 的 `ultra` 原样发送，`2f57f28a` Bash 路径拒绝规则也匹配写出来的路径，`035f0ce6`、`c4ba4756`、`899f2710`、`22283480` 发布门禁；#1396 的 `8587e41f` PowerShell 工具做同样的修复；其余是文档提交。另有直接提交到 master 的 `51d3573d`：release workflow 的 macOS 构建改用 `macos-latest`（`macos-14` 镜像已下线）。
- 对应 issue：#1357；#1358（#1360、#1361）；#1369（#1374）、#1370、#1376（#1381）、#1372（#1375）、#1373（#1390）、#1377（#1378）、#1379（#1380）、#1382（#1385）、#1383（#1387）、#1384（#1386）、#1388（#1391）、#1389（#1364）、#1392（#1393）、#1394（#1395）。

### 变更内容

#### 需要用户处理的行为变化

- Codex 式压缩（`compact.mode: "codex"`）写摘要时与 Codex 一样只原样保留最近的用户消息：模型回复、工具调用（包括 `Write` 写入的文件内容）和工具结果交给摘要，不再保留；放不下的那条只留开头，图片等非文本内容不保留；`!` 命令和本地斜杠命令的输出不算用户消息。此前多次大 `Write` 后 `/compact` 几乎不减少上下文，实测压缩后的下一次请求由 1,253,245 字节降到 34,344 字节。OpenAI 服务端压缩与默认的 `claude` 方式不变（#1362）。
- 在 Bun 下运行时（包括 Bun 构建的 binary），设置文件、自定义主题和 cron 文件改为每 500 ms 轮询一次，外部改动最多晚一个轮询间隔生效（#1361）。
- Advisor 只在设置了 `CLAUDE_CODE_ENABLE_EXPERIMENTAL_ADVISOR_TOOL=1` 时使用；不设时请求里没有 advisor 工具和 advisor 相关的 beta 标识，`/advisor` 不出现，`--advisor` 只打印一条警告。设了之后，Claude 模式（Anthropic API，包括自定义 `ANTHROPIC_BASE_URL`）下发给模型的请求都带 `advisor-tool-2026-03-01`，没有选顾问时也带；主模型不是 Claude 3、Opus 4.7 及更早的 Claude 4 系列（含 Haiku 4.5、Sonnet 4.5、Sonnet 4.6）或 Sonnet 5 时（网关自己的模型名算作支持），主对话和子代理的请求还带 `mid-conversation-tool-changes-2026-07-01` 和 `mid-conversation-system-2026-04-07`。网关按 Anthropic 的报错格式拒绝这些标识时，客户端去掉它们重发，本次启动内不再对该地址发送；网关用其他措辞拒绝时每一轮都报 `API Error: 400`，需要设置 `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1`（只用本地 advisor）或去掉开关。`CLAUDE_CODE_ENABLE_LOCAL_ADVISOR_TOOL` 已去掉，设了不起作用（#1372、#1388、#1392、#1393）。
- OpenAI provider 下 effort 为 `ultra` 时请求里发 `ultra`，不再改成 `xhigh`（v2.1.297 起，#945，改成了 `xhigh`）；ChatGPT 账号、API key 和兼容网关都一样。服务端不接受时显示 API 错误，用 `/effort` 换一档即可。`ultracode` 和数字档位仍发 `xhigh`（#1395、`c6f5ca47`）。
- 默认客户端版本号改为与官方 Claude Code 2.1.327 和 Codex CLI 0.170.0 一致：用 Claude 账号登录时模型请求的 `User-Agent` 从 `claude-cli/2.1.318` 改为 `claude-cli/2.1.327`，并和官方一样带上 SDK、client app、workload 后缀；API key、自定义网关、Bedrock、Vertex、Foundry 的模型请求和其他请求（`claude-code/<版本>`）从这个构建自己的版本号改为 2.1.327；Claude 一侧模型请求的 `X-Stainless-Package-Version` 统一为 `0.128.0`（之前只有 Claude 账号登录时这样发，其他接入方式发实际 SDK 的 `0.80.0`）；用 ChatGPT 账号登录 OpenAI provider 时的 Codex 版本从 `0.166.0` 改为 `0.170.0`。需要别的版本号时用下面的 `versionNumber` 设置（#1394、#1395）。

#### 新功能

- Code Mode（实验性，移植自官方 2.1.325）：以 `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` 启动后，模型只用一个 `REPL` 工具，写一段 JavaScript 一次调用 `Read`、`Grep`、`Bash` 等工具，每次调用照常做参数校验、hook 和权限确认；以 `auto` 或 `bypassPermissions` 启动时另有 `Poll` 工具，脚本在后台跑、结果在同一轮送回；等待时用户输入会结束等待，之后完成的脚本在空闲时开启新一轮。没有设置项或 `/config` 开关；`-p`、SDK、IDE 插件、后台会话、teammate 窗格、Remote Control 与 `--remote` 不开启。Code Mode 会话要在打开开关时恢复才继续用 Code Mode；不设开关恢复时改用普通工具继续，之后打开开关再恢复时重新用 `REPL`（#1363）。
- ChatGPT 登录时 `/usage` 新增 Credits 一节，显示 credits 余额和按 25 credits = 1 美元换算的参考金额（如 `Credits: 12,500, USD: $500.00`），不是会话费用；无限额度显示 `Credits: Unlimited, USD: N/A`，没有余额数据时显示 0（#1357、#1359）。
- Advisor 顾问模型（实验性，移植自官方 2.1.325）：以 `CLAUDE_CODE_ENABLE_EXPERIMENTAL_ADVISOR_TOOL=1` 启动后，用 `/advisor` 选一个顾问模型（选择框列出的模型和 `/model` 相同；也可以输入别名 `fable`、`opus`、`sonnet` 或任意模型名，`off` 关闭），主模型在动手前、卡住时和收尾前调用 `advisor` 工具向它请教。没有模型等级限制，`availableModels` 允许的任何模型都可以给任何主模型当顾问。选择写入用户设置 `advisorModel`；`--advisor <模型>` 只对本次启动生效。对话里显示 `Advising using <模型>` 以及已审阅、拒绝、不可用三种结果，顾问用量按顾问模型的价格计入会话费用。主模型支持时，`/advisor` 的开和关在当前对话里立刻生效。不读官方的远程开关，`CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1` 优先关闭。服务端顾问没有对真实账号验证。说明见 `docs/features/advisor.md`（#1372、#1392、#1393）。
- 本地 advisor（官方没有）：打开 advisor 后，请求先使用服务端的 `advisor` 工具；接口不能运行它时由客户端代为完成：`advisor` 作为客户端执行的普通工具出现在请求里，主模型调用时，客户端把对话的文字记录单独发给顾问模型，回复作为工具结果交回。用于不运行服务端 advisor 的网关（#1388）。以下情况由本地 advisor 回答：接入方式不是 Anthropic API、设了 `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1`、服务端拒绝了顾问（包括 Anthropic 措辞的拒绝和网关自己措辞的 400、422；客户端换上本地 `advisor` 工具把这次请求重发一次，成功后当前对话之后都由本地 advisor 回答），或者对话中途才选顾问而主模型不支持中途开关。开、关、换模型从下一次请求起生效；顾问请求失败后最多重试 2 次；顾问用量记在顾问模型名下。说明见 `docs/features/advisor.md`（#1388、#1391、#1392、#1393）。
- Remote Control 失败处理（移植自官方 2.1.325）：失败状态带上原因类别，认证失败后同一账号重新登录时自动重连，其他终止性失败不自动重连；对话里显示一行 `Remote Control disconnected — <原因>`，同一行不重复，结尾按类别给下一步：认证失败加 ` — run /login to restore Remote Control`（原因里已提到 `/login` 时不加），会话在别处结束或原因里已说明怎么做时不加，其他情况加 ` — run /remote-control to reconnect`；失败后输入 `/remote-control` 打开失败说明，组织策略拒绝有单独的提示；Code Mode 会话里 Remote Control 拒绝启动（#1364、#1389）。
- Terminal 工具新增交互输入授权：`new-session` 带 `"inputMode": "interactive"` 时，必须由用户明确批准一次（bypass 和 auto 模式下也要），之后只对返回的那个会话放行输入，会话结束为止，不写全局允许规则；批准后该会话里的输入不再按 Bash 拒绝规则检查。不带这个参数时行为不变；其他 action 带这个参数会被拒绝（#1378、#1377）。
- 新设置 `versionNumber`，可以逐项设置请求里发送的客户端版本号：`ClaudeOAuthClientVersion`、`ClaudeApiClientVersion`、`ClaudeSDKVersion`、`CodexVersion`，没写的字段用默认值；某个字段不合法时只忽略这个字段并提示设置错误，同一文件的其他设置照常生效。见 [客户端版本号](docs/features/client-version-numbers.md)（#1394、#1395）。

#### 修复

- macOS 上启动后马上输入（如 `/help`）不再卡几秒：Bun 注册 FSEvents 原生 watcher 时会阻塞读取输入的主线程，实测 `help` 显示出来由 7,184 ms 降到 78 ms。Node 运行时仍用原生事件（#1358、#1361）。
- 恢复很长的会话后 `/clear` 或 `/new`，欢迎画面和输入框重新出现在视口里；此前虚拟滚动沿用旧的范围和滚动偏移，画面停在几千行之外（#1358、#1360）。
- agent 的 `tools` 列出了工具、却一个都解析不到，而会话本身有可用工具时，按官方拒绝启动，不再以零工具运行；`tools` 用通配符或继续已有 agent 时仍照常启动，只写日志；一轮开始时已被中断的请求按官方记为中断，刷新提示上下文期间才中断（如 Mods 的 `prompt.context` hook）仍以中断原因拒绝（#1363、`c78cf77d`）。
- 子 agent 用 `SendMessage` 发给主对话的消息显示为 `Agent · <名字>` 加正文，不再带原始 `<agent-message>` XML 和用户的 `❯` 前缀；人为引用的 XML、非后代的 peer 和格式不对的消息不当作可信 agent 消息（#1380、#1379）。
- claude web：刷新页面或点开会话后马上聚焦输入框或发消息，不再误报 “This chat is open in another tab”，消息也不再退回输入框（#1387、#1383）。
- 设置了 `ANTHROPIC_BASE_URL` 时，网关模型缓存因为没有凭据等原因无法校验，按没有缓存处理，不再在每一轮抛错；构建出的 binary 不受影响，影响的是从源码运行的测试（#1390、#1373）。
- 拒绝规则写的是符号链接本身时（例如 `Read(./.env)`，而 `.env` 链接到项目外的文件），`cat .env`、`tac .env`、`cat < .env` 等 Bash 命令现在会被拒绝。此前只按链接目标匹配，默认模式下会询问，`bypassPermissions` 模式下直接执行。项目目录本身经过符号链接（例如 macOS 的 `/var` 到 `/private/var`）时 `Read(./...)` 拒绝规则同样生效。允许规则仍只按链接目标匹配；`Read` 工具不受影响（#1395、`2f57f28a`）。
- Windows 上的 PowerShell 工具（`CLAUDE_CODE_USE_POWERSHELL_TOOL=1` 时启用）有同样的问题，`Get-Content`、`gc`、`cat` 等也已修复；路径里带反引号、只能猜测路径时，也按写出来的路径检查拒绝规则（#1396、`8587e41f`）。

#### 发布门禁

- binary 门禁的 driver 跟上 10-27 之后的产品变化：session title 提示词、补全指针 `❯`、Terminal 工具改名 Tmux、隐式团队取代 TeamCreate、agent 面板取代 @pill 和 ctrl+t、TaskStop 取代 TaskOutput 等。
- `terminal-interaction`、`terminal-canonical-diff` 改为以 `bounded_terminal_verify` 判定：对封存的字节只读重跑 `terminal-capture-driver.mjs verify --bounded`，核对采集身份、输入和独立 PTY 逐帧重放。完整原生证明（子进程读入与 parser/consumer 归属、termios 全过程、无观测时的产品时序）仍然执行，结果记为 `full_terminal_coverage`，目前是 `not covered`，不计入结论。
- `builtin-mods` 的 `terminalEvidence` 只要求 7 个 side 的帧都经过独立校验，产品时序等价只记录不判定；最终复验仍拒绝会改变渲染时序的 v1 ACK 采集器。
- `builtin-mods` 的 macOS sandbox 不再拒绝读取 `/Library/Application Support/ClaudeCode`：拒绝时产品扫描 `managed-settings.d` 得到 EPERM，弹出阻塞的 Settings Error，测试超时。现在开跑前把这个目录下每个文件的名称、大小和 sha256 记到 `host-managed-settings.json`；只允许 `managed-settings.json` 和 `managed-settings.d/` 下内容为空或 `{}` 的文件，其他情况报环境不满足。`/Library/Managed Preferences` 仍然拒绝读取；Linux 照旧用空 tmpfs 盖住 `/etc/claude-code`。
- `builtin-mods` 的 telemetry 场景按 #206（`579bb424`）的结果改为期望没有内置 telemetry Mod：开启 `telemetry@builtin` 且隐私开关打开时不发任何 host 调用。最终复验按归档回执（archive receipt）重新评估已归档的各 side；此前复验不带归档位置，所有原生 side 的关闭身份检查都失败。
- macOS 上 PTY 输出队列满时，内核对 ONLCR 换行会输出 `\r\r\n`；原生帧重放现在每个换行最多接受一个重复的 CR，且只在原始字节里确实有时接受。此前重放把它当成来源不明的字节，产生不了 Ink 帧。
- 终端 target 的覆盖检查也改用 bounded 校验；此前覆盖检查仍跑完整校验，已通过的终端 target 被列为 invalid。
- `model-discovery-picker` 按选择器里的行选中发现的模型，并确认 “Switch model?” 对话框：`/model` 选择框第一行是 Default，driver 此前固定按 `1`，选中的是 Default，之后的 3 项检查都缺证据（#1395、`899f2710`、`22283480`）。
- `effort-openai-responses-wire` 按每个模型保存的 effort（`modelSettings.<model>.effortLevel`）检查，期望 `ultra` 原样发送、只有 `ultracode` 发 `xhigh`（#1395、`c4ba4756`）。
- 新增 target `client-version-headers`：默认、全部覆盖、只覆盖 `CodexVersion` 三组设置，分别在 OpenAI API key、Claude 一侧 bootstrap、ChatGPT 登录三种接入方式下对假服务录请求并检查版本号（#1395、`035f0ce6`）。
- 门禁 target 分为 7 组（terminal、mods、agents、workflow、openai、models、ssh），可以用 `--group` 或 `--only-target` 单独跑。只跑一部分时结果写 `scope: partial`，通过时 `overall_verdict` 为 `partial_passed`；`--merge-manifests` 合并 HEAD、binary、baseline、driver 的 sha256 和 required targets 都相同的几次结果，同一 target 以较新的一次为准。
- 发布验收改为增量作废：修复只作废受影响流程上的结果。纯文档修改只重跑 docs 审计（改了 CHANGELOG 或 README 时另跑 release-check 的文档阶段）；产品代码和仓库根 `scripts/` 的修复整体重跑 `make release-check`，feature 测试和 binary target 只重跑受修复 diff 影响的部分；依赖、构建配置和构建打包脚本的改动仍作废全部四路。
- 除上面列出的改动，这几个 target 原有的检查没有放宽。Code Mode（`REPLTool`、`PollTool`）、Advisor（`src/utils/advisor.ts`）、Remote Control（`src/bridge/`）、虚拟滚动（`useVirtualScroll`）和 Bash、PowerShell 的路径校验（两个 `pathValidation.ts`）的改动不会触发任何 binary target。Codex 式压缩（`codexCompact.ts`）会触发 `openai-remote-compaction`，设置变更检测（`changeDetector.ts`）和 Terminal 工具（`TerminalTool.ts`）会触发 `deferred-tool-discovery`，#1360 的渲染改动会触发 `terminal-interaction` 和 `terminal-canonical-diff`，但这些 target 不检查对应的新行为（压缩只保留用户消息、500 ms 轮询、`inputMode` 授权、`/clear` 后的视口）。

### 测试覆盖

- #1366 起每个 PR 合并前并入最新 `dev`，PR CI 全绿：单测 5 片、lint 与 tsc、Linux 沙箱、官方对照、macOS/Windows e2e 与 web e2e。#1362、#1361、#1363、#1359、#1360 合并时没有 PR CI（2026-10-30 至 2026-11-17 10:22Z 之间仓库没有 CI 运行），它们的改动从 #1366 起包含在每次 PR CI 里。#1361 并入 `dev` 后单测第 3 片的设置 watcher 用例在负载下失败（轮询器在 chokidar ready 之后才取首个样本），测试改为等首个样本后再写，8 路并行下由 3/24 次失败降为 0/24。
- #1363：Code Mode 对照场景（tmux + 假 API）20/20 个、333/333 项检查通过（构建 `7c74f63c`，早于 `c78cf77d`，见 `docs/research/code-mode-conformance-20261116.md`）；上一轮发布验收在 `45d27605` 上加入 `c78cf77d` 的等待中按 Esc 场景后重跑，21/21 个、351/351 项通过（见 PR #1366 说明）；转录（Ctrl+O / Ctrl+E）与后台等待画面与官方 2.1.325 对照。#1362：`codexCompact.test.ts` 20 项，新 binary 上 30 次大 `Write` 后 `/compact` 的请求体积对照见上。#1360：新 binary 上 3000 条历史的 `/clear`、`/new`、resize 与 PageUp/PageDown。#1359：新 binary 上 `/usage` 的字符串余额与无余额两种情况。
- 只改测试和 CI 的 PR：#1367 PTY 证据测试把临时 fixture 目录解析成真实路径；#1368 `query.mods` 的两个测试不再受本机 memory 和 ChatGPT 登录影响；#1374 单测 CI 补跑 `src/`、`web/src/` 顶层的 34 个测试文件（#1369）；#1381 放宽两处在慢 CI 机器上超时的时间上限（#1370、#1376）；#1385 自定义主题的 watch 步骤等轮询器启动后再开始（#1382）；#1386 Code Mode 测试在脚本到达 Waiter 调用后停止（#1384）。
- 11-17 的发布验收（四路：单测与交互、`make release-check`、binary 门禁、文档审计）按增量作废进行。`45d27605` 上：`src/` 下全量单测 9171 项通过、67 项失败，失败项在 `v2.1.297` 上同样失败，或是环境相关、偶发；binary 门禁 16 个 required target 加 readiness smoke 全部通过（binary sha256 `7339cf09…`）。之后的 `fcb3aa8a` 只改了 `scripts/mods-test-lab.mjs`：`make release-check` 整体重跑通过，`mods-test-lab` 测试 35 项通过、1 项跳过，`builtin-mods` 和 readiness smoke 在新 binary（`d22712a2…`，与前者只差内嵌的 `CHANGELOG.md`）上重跑通过，其余 15 个 target 保留 `45d27605` 上的结果；其余提交是纯文档，只重跑文档审计。已知旧失败：`scripts/verify-pty-terminal-evidence.test.mjs` 的 sealed proof 用例在 macOS 默认 `TMPDIR`（`/var` 是 `/private/var` 的符号链接）下失败，`v2.1.297` 上相同，不在 `make release-check` 内。门禁没有覆盖的路径见上面发布门禁一节的最后一条。
- Advisor（#1372，PR #1375，在 `b4d555e6` 上，之后只有文档改动）：9 个 advisor 相关测试文件 67 项通过，`claude-advisor-contract.test.ts` 在子进程里另跑的 24 项通过；`tsc` 通过，改动的 35 个 `src` 文件 eslint 通过，`make build` 通过。PR 的 CI 跑了全部单测分片和 lint，均通过，其中包括 #1374 起 CI 才运行的 `src/`、`web/src/` 顶层 34 个测试文件；此前的 CI 运行里出现过的失败记录在 #1370、#1383、#1384，原因都不在本次改动的代码里，另有一次 Windows 清理临时目录时的 `EBUSY`，重跑通过，原因没有查明。binary 在 tmux 里对假 API 跑了 6 个场景（#1393 之前 advisor 默认打开时的行为）：没有选顾问时请求带的 beta 标识、网关两种拒绝措辞、`/advisor` 对话中途开关、`--advisor` 校验与启动提示和选择框、system turn 被拒后的回退；这 6 个场景是 rebase 到 `dev` `3eeb314e` 之前跑的，rebase 没有改动 advisor 的代码。
- 本地 advisor（#1388，PR #1391）：新增和扩展的 6 个测试文件 56 项通过，其中 `claude-advisor-contract.test.ts` 在子进程里另跑 28 项，新增的 4 项走真实的请求管线和假客户端；`bun run check:changed`（eslint、`tsc`、改动文件的单测）通过，`make build` 通过。在一个 Anthropic 格式的自定义网关上实测（#1393 之前，用当时的 `CLAUDE_CODE_ENABLE_LOCAL_ADVISOR_TOOL=1` 打开本地 advisor）：主模型 Sonnet 5.5、顾问 Opus 5.5，`-p` 两次、交互界面一次。录下的请求显示：主请求只带普通的 `advisor` 工具，不带 advisor 相关 beta 标识；顾问请求不带工具；`/advisor off` 之后的请求不再带 `advisor` 工具。其他接入方式、子代理里的调用没有实测，顾问请求失败只有假 API 的测试。
- Advisor 改为显式开关、去掉等级表、失败后退避到本地（#1392、#1393，`feat/advisor-local-fallback` 分支）：提到 advisor 的 13 个测试文件加 `errors.test.ts` 共 126 项通过，`claude-advisor-contract.test.ts` 在子进程里另跑 39 项；测试覆盖不设开关时请求里没有任何 advisor 内容、只设已去掉的 `CLAUDE_CODE_ENABLE_LOCAL_ADVISOR_TOOL` 不起作用、任意主模型和顾问都先发服务端条目、Anthropic 措辞和网关措辞的拒绝之后重发请求换上本地 `advisor` 工具、`/advisor` 的候选取自 `/model`。把开关检查从 `isAdvisorEnabled()` 里去掉时其中 8 项失败（含 contract 子进程）。删除的测试是等级表和配对规则、备用条目、搭配不兼容时显示报错的用例；“没有可去掉的内容时按原样重发”一项的预期从 2 次请求后报错改为第 3 次去掉顾问后得到回复。`tsc`、`bun run check:changed`、`make build` 通过。在一个 Anthropic 格式的自定义网关上实测（主模型 Opus 5.5，`-p`，录下请求）：不设开关时只有一次请求，没有 `advisor` 工具和 advisor 相关 beta 标识，stderr 显示 `--advisor` 被忽略的警告，只设 `CLAUDE_CODE_ENABLE_LOCAL_ADVISOR_TOOL=1` 时相同；设开关、顾问 Fable 5.2 时，带服务端顾问的请求得到网关措辞的 422，重发得到回复，之后的请求带本地 `advisor` 工具，顾问给出建议；顾问是网关没有的模型名时，重发的请求已经带本地工具，顾问请求发了 3 次（503）后主模型收到工具错误并继续回答；再加 `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1` 时第一次请求就带本地工具，没有 advisor 相关 beta 标识。交互界面里 `/advisor` 选择框列出 `/model` 的模型，`/advisor opus 5.5` 保存为 `Opus 5.5`，网关没有的模型名显示 `Invalid advisor model`。api.anthropic.com 上的服务端顾问、不再预先声明备用条目之后的表现、对话中途先后用到两种 advisor，只有假 API 的测试。
- OpenAI `ultra`（#1395）：`openai-compat.test.ts` 检查 `ultra` 原样发送、`ultracode` 发 `xhigh`；binary 门禁 `effort-openai-responses-wire` 检查请求里的值。服务端拒绝 `ultra` 后显示 API 错误这一条没有专门测试，走的是通用的 400 错误路径。
- 拒绝规则（#1395、#1396）：`bashPermissionHardening.test.ts` 检查指向项目外的符号链接在 `Read(./.env-link)` 和 `Read(**/.env-link)` 下，`cat`、`tac`、`cat <` 在默认和 `bypassPermissions` 模式下都被拒绝；新增 `PowerShellTool/pathValidation.test.ts`，对同样的符号链接检查 `Get-Content`、`gc`、`cat` 和带反引号的路径。只有单测：两个 `pathValidation.ts` 不触发 binary target，没有 tmux 交互验证；PowerShell 测试用手写的解析结果直接调用 `checkPathConstraints`，没有经过真实的 pwsh 解析，也没有在 Windows 上运行过（单测 CI 只在 ubuntu 上跑，而这个工具只在 Windows 上启用）；项目目录本身经过符号链接的情况只有 macOS 的 `tmpdir()` 会测到。Edit 类拒绝规则、glob 的基础目录是符号链接、allow 规则写链接本身时不放行项目外的目标，这几种情况没有专门用例。
- `versionNumber`（#1395）：`versionNumbers.test.ts` 覆盖多层设置合并、不合法字段和非对象 `versionNumber` 只丢弃该项并提示、二次读取仍提示；`cchFetch.test.ts` 覆盖 Claude 账号、API key、自定义网关、Bedrock、Vertex、Foundry 的 `User-Agent` 和 `X-Stainless-Package-Version`，自定义头优先，OpenAI 模式（ChatGPT、API key、`OPENAI_BASE_URL`）不带 `x-stainless-*`，`cc_version` 不变；`openai-compat.test.ts` 覆盖 ChatGPT 的 Responses、压缩、WebSocket 握手和重试时读到新的 `CodexVersion`，API key 网关和 tunnel 不带 `version`；`policyLimits/userAgent.test.ts`、`SSETransport.userAgent.test.ts` 覆盖辅助请求的 `claude-code/<版本>`。binary 门禁 `client-version-headers` 9 个场景通过；Claude 账号登录和 Anthropic 模型请求只有单测，Bedrock、Vertex、Foundry 和自定义网关只断言了默认值。
- 本轮发布验收（四路）。`5377b047` 上先跑一轮，修正文档后在发布准备分支上重跑；之后只有 CHANGELOG 改动：
  - 单测（`80d7121f`）：release 范围内改动的测试和改动实现的直接、相邻测试共 590 个文件，5138 项通过、3 项失败，失败都在下面 16 个已有失败的文件里；`code-mode-conformance` 的 `mock-api.test.ts` 要带 `./` 前缀才能被 bun 找到，单独跑 12 项通过。按 CI 的方式逐文件跑全量 1238 个文件，9715 项通过、24 项失败（17 个文件）。其中 16 个文件在 `v2.1.297` 快照上失败项和报错相同，`refresh.test.ts` 是 macOS `/var` 符号链接导致，把 `TMPDIR` 换成真实路径后通过；另一个 `modelNonInteractive.test.ts` 读了本机 `~/.claude/settings.json` 里保存的 effort，空 HOME 下重跑通过。
  - `make release-check`（`80d7121f`）各阶段通过。
  - binary 门禁（`fa63d919`）：driver 按 `v2.1.297..HEAD` 算出 21 个 required target，加 readiness smoke 全部通过（binary sha256 `e9fbc69a…`），和 `5377b047` 一轮的 target 相同。`terminal-interaction`、`terminal-canonical-diff` 只有 bounded 验收，`full_terminal_coverage` 仍为 `not covered`。
  - 文档审计发现的不符（本条目的门禁覆盖说明和提交归属、`docs/features/permissions.md`、`openai-provider.md`、`effort.md`）已在发布准备提交里修正。

## 2026-11-11 - v2.1.297 - hooks exec-form 命令注入修复、上下文窗口档位、自动压缩超长恢复、OpenAI apply_patch 工具、claude web 的 Mods 界面与会话设置保留、与官方共用设置、ctrl+Enter 低延迟发送、Teams 与 headless 退出修复

### 版本状态

- 发布候选：`dev` 合并到 `master` 后打 tag `v2.1.297`。本条目汇总 `v2.1.296` tag（master `7afd831`）之后至 PR #1356 的全部变更（含 11-12 第三轮子系统测试的修复）（含 11-11 发布验证的修复），来自 11-05、11-06 两次全面测试、之后 Round 2–6 的跨子系统回归，以及 11-07 至 11-11 的缓存基准、压缩审计与 claude web 修复；`Makefile VERSION`、README 与构建文档的发布版本同步为 `2.1.297`，`package.json` 保持 `0.0.0-dev`。版本号与官方版本号无对应关系（本轮对照基线为官方 2.1.318，后续回归为 2.1.319）。

### 关联提交

- PR 合并提交（`git log --first-parent 7afd831..dev`）：#812 11-05 全面测试 23 项修复（Agent、Teams、启动退出、hooks 权限、Mods、Web、Prompt）；#815 PR CI 关键路径缩短、没拿到 runner 的 job 自动重跑、release 并行构建；#795、#820 Windows 沙箱用户 profile；#818 第一轮修复的复现测试、web 404 判断与 Mods Unix socket 重定向；#822、#824 构建缓存、e2e 去重构建、单测分片平衡、合并时自动关 issue 与 automerge；#827 给忙碌的 agent/teammate 发的消息切换视图后仍可见；#829 OAuth User-Agent/stainless 同步官方 2.1.318、Codex 客户端 0.166.0；#831 网关回复缺 `usage` 时 `/model` 校验崩溃；#832 网页一次只接一条 socket；#834、#841 ctrl+Enter 立即发送；#836 Ctrl+O 崩溃；#839 Mods 流式中断超时、ChatGPT 启动不等用量查询；#843 `query.promptCompose` 单测隔离；#863 Web UI 8 项修复；#866 会话标题请求与 Rewind 列表；#874 SDK/headless；#875 `-p`/SDK `--agent`；#876 hooks exec-form 与 async 输出；#877 plugin marketplace 与 validate；#878 plugin 的 workflows 目录；#880 社区 mod 加载兼容与 hook 错误显示；#881 channel reply 工具；#883 网页立即发送；#884 恢复并行工具调用；#887 spinner；#888 网页 Teams 待办；#891 LSP 工具与 command plugin 来源；#893、#903 选择器 Tab 后的按键；#895 网页输入框；#897 Mods Worker 崩溃警告；#899 网页引用回复；#901 网页本地打开；#905 预览旁对话区可拖动宽度；#906 发布准备；#908 三平台 web e2e 覆盖系统打开程序；#911 REPL 串流按整行重绘；#915 与官方共用设置（`openaiModel`、按模型 effort、界面偏好）与 auto mode 分类器容忍缺 `usage`；#916 无 soffice 的 PPTX 预览与 PDF/幻灯片选字评论；#921、#929 单测负载竞态；#923、#925、#927、#931 claude web 的 Mods 界面（面板、band、toast、status、对话行、输入框 hooks、Client 沙箱）；#937 web × Mods 第二轮修复；#940 换模型载入该模型的 effort、`/plugin` 选项 Tab 与 Esc；#944 子代理下的 Mod 状态、配置中不报缺少 options；#949 headless 首个请求前 SIGINT；#953 headless teammate 权限请求、退出时结束独立进程组的 shell 子进程；#955 SDK `reload_plugins` 的 `add_plugins` 与 plugin `version`；#956 ChatGPT 目录 effort 档位、起始页模型、ChatGPT 额度、`turn.step` effort；#960 流式回退结果保持可见；#962 hook 把 MCP 输出改写为对象；#964 OpenAI 远程压缩与 `session.compact` mod；#968 plugin skill hooks、新建设置文件、`//tmp` 标签；#970 项目模式 teammate 工具与批准、首轮前改设置重启；#971 ChatGPT 模型发现后重新解析默认模型；#976 SDK 输入关闭时保留 teammate、SIGINT 时写出 result；#980 OpenAI 路径 PDF、ChatGPT 额度错误、`@` 提到的 PDF；#982 中途开关 mod 后的 `/` 菜单、web 显示 mod hook 错误；#983 频道回合不再重跑 SQLite 记忆召回；#989 `/rewind` 后 `/branch`、带图消息的 rewind 行、OpenAI 路径 SDK document；#994 断流不重复执行工具、Bash stdin 与 `!` 引号、无 `usage` 时自动压缩；#997 teammate API 失败通知负责人、分屏 teammate 继承 MCP 与 CLI 规则；#999、#1001、#1003、#1005 OpenAI 路径 `apply_patch` 工具与 hooks；#1007 `CLAUDE_CODE_MAX_CONTEXT_TOKENS`；#1012 ChatGPT 目录上下文窗口；#1013 频道回合不计入 everyTurns 提取、SessionStart `fork`、画布页签保留 Mod Client；#1015 `-p`/SDK team shutdown 保底；#1017、#1019 上下文窗口档位；#1021、#1025 文档同步与 11-07 缓存基准；#1026 ChatGPT `-p` 首个请求不等 Codex Apps 工具列表；#1027 ChatGPT 下 ToolSearch 加载工具不再让提示缓存整体失效；#1029、#1031 文档同步与缓存基准 Wiki 页；#1033、#1035 ChatGPT `-p` 首次运行等账号模型目录；#1036、#1039、#1042、#1043、#1044、#1047、#1048、#1049、#1050 缓存基准 Wiki 页与图表；#1038 `-p` 负责人不在 teammate 仍在工作时要求 shutdown；#1041 OpenAI 路径系统提示词精简；#1045 fork 介绍文章；#1051 Bash 与 Terminal 的 tmux 不碰用户的 tmux server；#1053 网页显示会话进程退出原因；#1055、#1059、#1061、#1070 `bench/` 基准套件与公开基准扰动；#1057 网页新会话的模型标签；#1063 Terminal 工具改名 Tmux；#1065、#1066、#1067、#1068 GitHub Pages 项目网站与网页演示；#1072 `-p` 后台任务等待上限；#1078 网关后非 Claude 模型内联工具、Tmux 输出队列满时保留输出；#1079、#1081 自动压缩（超长恢复、OpenAI 超长错误、保留已加载工具、压缩后列出 skill 与 Tmux 终端、连续压缩断路器）；#1084、#1086、#1090 claude web 会话设置与刷新状态保留；#1091 本条目补到 #1090 与文档同步；#1092 公开基准通过率结果；#1093 网站 `/benchmark` 页填入公开基准结果；#1095 `-p`/SDK 默认 effort `high` 与收尾提示规则；#1100 claude web 在 `/clear`、断线与服务重启后保留对话；#1103 本条目补到 #1100；#1104 SQLite 记忆冷索引加速、召回与 SearchMemory 新记忆优先、`bench/` 多会话记忆任务；#907、#1107 发布合并与并回 dev；#1109 网页记忆搜索；#1111 系统提示词去掉产品形态一行与 headless 的 `/fast` 提示；#1113 Memory 规则精简、去掉外部 Output efficiency；#1114 未发布条目；#1115、#1116 发布准备（版本号保持 `2.1.297`）；#1118 文档补充；#1119 skill 描述上限恢复官方的 1536；#1121 MCP Apps；#1123、#1128 网站与功能文档简体 / 繁體 / English；#1125、#1130 FrontierHarness v1.0 基准与结果；#1131 本条目补到 #1130；#1133 网站首页 Goal 演示改为由 Claude 用 `Goal` 工具设定目标；#1134 本条目补到 #1133；#1136 去掉未使用的 devDependencies `webcrack`、`restringer`（其依赖 `isolated-vm` 在 Node 26 上让 `bun install` 失败）；#1138 网站 Goal 演示改为回放真实 CLI 的 tmux 录制；#1139 本条目补到 #1138；#1141、#1144、#1147 网站全部导览场景（含账号切换）改为真实 CLI 的 tmux 录制回放并新增 peers 场景；#1145 本条目补到 #1144；#1148 本条目补到 #1147；#1150 `apply_patch` 每个文件一行并按顺序应用；#1152 `apply_patch` 按对应的 Edit/Write 检查权限；#1154 本条目补到 #1150；#1156 网站账号切换场景按新的 `apply_patch` 显示重录；#1157 本条目补到 #1152；#1158 本条目补到 #1157；#1165 本条目补到 #1164；#1164 11-11 发布验证修复 MCP Apps 跨 server 调用与 `apply_patch` 移动文件的行（#1160、#1161）、按需建好的记忆索引仍显示未建（#1163），文档补齐（#1162）；#1167 bypass 下删除命令按官方只在可能落到受保护路径时确认；#1159 OpenAI provider 默认只给 `apply_patch`；#1169 Agent/Teams 第三轮修复；#1177 Bash deny 规则覆盖嵌套命令、Write/Edit 遵守 Read deny；#1183 记忆索引并发、`apply_patch` 目录与 BOM、Grep 单文件计数；#1184 claude web 文件预览不再执行脚本、MCP 同名工具；#1185、#1194 Mods 状态行、`tool.call` 错误信息与主线程卡顿超时；#1186 plugin marketplace 无效条目与 plugin id；#1193 `--debug-file` 不可写时不退出；#1198 本条目补到 #1194；#1199 `settings.json` 与 `installed_plugins.json` 跨进程写锁；#1200 本条目补到 #1199；#1202 Bash ask 规则覆盖嵌套命令；#1208 记忆符号链接循环、并行 plugin 设置写入、`apply_patch` deny 与空文件；#1212 Agent/Teams 第四轮修复（并行 TaskUpdate、`-p` workflow 停止通知、`/tasks` 计数）；#1218 claude web 核准全文、`/api/files` 范围、MCP 不再收到 session token、并行 `mcp add`；#1220 `LocalMainSessionTask` 单测恢复真实模块；#1222 设置写锁后续；#1227 hook 后台子进程挂起、skill 权限与重复；#1228 plugin 缓存丢弃外部符号链接、plugin CLI 修复；#1230 Mods hook 取消与等待中的提示；#1232 `/model` 选择器；#1233 本条目补到 #1232；#1236 网页拒绝即中断、Hooks 对话框保留外部 hooks；#1237 本条目补到 #1236；#1240 web e2e 终端行等详情加载后再断言；#1241 Hooks 对话框按列表显示的 hook 编辑与删除；#1242 本条目补到 #1240；#1244 Hooks 对话框改为只读；#1245、#1246 本条目补到 #1245；#1249 SDK / 网页按文件以 Edit/Write 询问 `apply_patch`；#1250 网页每轮回复显示 token 用量；#1252 本条目补到 #1250；#1253 Teams 消息在一轮中途送达、general-purpose 队友不再重复附加 agent 提示词；#1255 宿主拒绝的 `apply_patch` 文件按 Edit/Write 列入 SDK `permission_denials`；#1256 本条目补到 #1253；#1259 可选设置 `compact.keepRecentRatio` 让自动压缩原样保留最近若干轮；#1260 本条目补到 #1255；#1261 Teams 负责人可结束本轮等待汇报、队友汇报后即结束本轮、空闲队友直接同意关闭，以及一轮中途读到的队友消息送到网页、不再丢失；#1264 Windows 沙箱 e2e 收尾删除临时目录时重试；#1266 web e2e 覆盖负责人一轮中途读到的队友汇报；#1267 本条目补到 #1264；#1268 本条目补到 #1267；#1271 Bash allow 规则剥掉 `command`/`noglob`、`[ ]` 视为只读测试、`cd .` 不算换目录；#1272 文档同步（#1255、#1253、`compact.keepRecentRatio`）；#1273 本条目补到 #1272；#1275 本轮开始时随提示读到的队友消息也推送给网页；#1278 本条目补到 #1275；#1277 Bash 自动放行判断与官方对齐第二轮（`[[ ]]` 内的 `&&`、`$((…))`、后台 `&`、外部 `<` 文件、只读命令清单与环境变量前缀）；#1284 公开基准页的 fork ChatGPT 格按当前 build 重跑；本条目补到 #1284 并同步 permissions.md（#1285）；#1281 网页输入框在 @ 选择、Mod 改写提示后立即移动光标；#1286 `noglob` 与语法错误命令的判断同官方；#1288 SDK `get_status` 单测不再启动 npm；11-12 第三轮子系统测试修复：#1291 `mcp list/get` 不再启动未批准的 server、`/mcp` 显示失败原因；#1296 MCP 权限工具宿主按文件确认 `apply_patch`；#1306 退出时结束仍在运行的 hook 命令；#1312 stdio MCP server 每次连接只启动一次；#1315 `keepRecentRatio` 至少摘要一轮、ChatGPT `-p` 结果不再为空；#1317 hook ask 覆盖 `apply_patch` 每个文件；#1318 Read/Edit deny 规则在 `cd`、`cp`/`mv` 与符号链接后仍生效；#1322 网页核准范围文字、模式提示、`apply_patch` 文件卡与 Mod 补全键盘操作；#1323 Skill deny 规则、plugin `user_config` 默认值与名称校验；#1329 Agent/Teams 第三轮修复；#1331 网页团队面板即时显示队友空闲；#1332 SDK 排队的 slash 命令单独成轮、取消后 Mod hook 可收尾；#1333 TUI 补全显示 Mod `prompt.autocomplete` 行；#1334 本条目补到 #1333；#1337 `claude web` 把插件与设置参数传给每个会话；#1338 本条目补到 #1337；#1339 Bash 权限与官方的最后几处差异；#1341 `sessionStorage` 重启单测把模块加载移出测试计时；#1342 本条目补到 #1341；#1344 只读命令按解析后的词判断、引号内的 shell 字符不再询问；#1345 本条目补到 #1344；#1351 网页记忆对话框空白预览与记忆索引写锁阻塞事件循环；#1353 网页把本地命令输出按 Markdown 显示；#1354 本条目补到 #1353；#1356 网页命令面板的 `/reload-plugins` 与会打开页面面板的 TUI 对话框命令。
- 对应 issue：#791、#798、#799、#800、#801、#802、#803、#804、#805、#806、#807、#808、#809、#810、#811、#813、#814、#816、#817、#819、#821、#823、#825、#826、#830、#833、#835、#837、#838、#840、#842、#844、#845、#846、#847、#848、#849、#850、#851、#852、#853、#854、#855、#856、#857、#858、#859、#860、#861、#862、#864、#865、#867、#868、#869、#870、#871、#872、#873、#879、#882、#885、#886、#889、#890、#892、#894、#896、#898、#900、#904、#909、#910、#912、#913、#914、#917、#918、#919、#920、#922、#924、#926、#928、#930、#932、#933、#934、#935、#936、#938、#939、#941、#942、#943、#945、#946、#947、#948、#950、#951、#952、#954、#957、#958、#959、#961、#963、#965、#966、#967、#969、#972、#973、#974、#975、#977、#978、#979、#981、#984、#985、#986、#987、#988、#990、#991、#992、#993、#995、#996、#998、#1000、#1002、#1004、#1006、#1008、#1009、#1010、#1011、#1014、#1016、#1018、#1020、#1022、#1023、#1024、#1030、#1032、#1034、#1037、#1040、#1046、#1052、#1054、#1056、#1058、#1060、#1062、#1069、#1071、#1073、#1074、#1075、#1076、#1077、#1080、#1082、#1083、#1085、#1087、#1088、#1089、#1097、#1098、#1099、#1101、#1102、#1105、#1106、#1108、#1110、#1112、#1120、#1122、#1124、#1127、#1129、#1132、#1135、#1137、#1140、#1143、#1146、#1149、#1151、#1155、#1160、#1161、#1162、#1163、#1153、#1166、#1168、#1170、#1171、#1172、#1173、#1174、#1175、#1176、#1178、#1179、#1180、#1181、#1187、#1188、#1189、#1190、#1191、#1192、#1195、#1196、#1197、#1182、#1201、#1203、#1204、#1205、#1206、#1207、#1209、#1210、#1211、#1213、#1214、#1215、#1216、#1217、#1219、#1221、#1223、#1224、#1225、#1226、#1229、#1231、#1234、#1235、#1238、#1239、#1243、#1247、#1248、#1251、#1254、#1257、#1258、#1262、#1263、#1265、#1269、#1270、#1274、#1276、#1280、#1282、#1283、#1287、#1289、#1290、#1292、#1293、#1294、#1295、#1297、#1298、#1299、#1300、#1301、#1302、#1303、#1304、#1305、#1307、#1308、#1309、#1310、#1311、#1313、#1314、#1316、#1319、#1320、#1321、#1324、#1325、#1326、#1327、#1328、#1330、#1335、#1336、#1340、#1343、#1350、#1352、#1355。

### 变更内容

#### 需要用户处理的行为变化

- 带 `args` 的 command hook（官方 2.1.318 的 exec 形式）直接以参数启动 `command`，不经过 shell。此前 `args` 被丢弃，`sh` 把 hook 的 stdin JSON 当脚本执行：hook 不运行，prompt 或工具输入里的 `$(...)` 会被执行（安全修复，#850）。
- 安装了提供语言服务器的 plugin 时 LSP 工具自动启用，不再需要 `ENABLE_LSP_TOOL`（#889）。
- 支持官方的 `command` plugin 来源：`plugin install`/`plugin update` 先显示要执行的指令，交互时问 y/N，非交互需加 `-y/--yes`；指令变更后再次询问；与官方不同，只在 update 时重跑指令，不在每次启动时后台重跑（#890）。
- ctrl+Enter 按官方的低延迟发送：每 200ms 决定如何把排队的输入送给模型，运行中的前台 Bash/agent 移到后台、输入在下一个工具边界加入，只在模型输出文字时打断回合并保留已输出的部分；排队的 bash 与斜杠命令仍打断回合（#840、#833）。
- Mods 声明 `tool.call` hook 时恢复并行工具调用，并发只取决于工具的 `isConcurrencySafe`，与官方 2.1.318 一致（#868）。
- 会话标题请求遵守 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`，失败只重试一次（#864）。
- effort 与官方一样按模型保存在 `modelSettings.<模型>.effortLevel`，用户设置里的顶层 `effortLevel` 不再读取（项目、本地、managed、flag 设置的顶层值仍有效）。升级后如果原来只在用户设置写了顶层 `effortLevel`，运行一次 `/effort <档位>` 按当前模型重新保存；`/effort auto` 会顺便清掉旧的顶层值。`/model` 切换模型时载入新模型保存的档位（#913、#938）。
- OpenAI provider 下 `/model` 写入新设置 `openaiModel`，不再写与官方共用的 `model`；启动时把 `gpt-`、`o<数字>`、`codex` 开头的旧 `model` 移过去（自定义 Anthropic base URL 时不动），与官方共用 HOME 时不再把 gpt 模型名发给 Anthropic（#912）。
- 官方 2.1.318 迁到 `settings.json` 的 12 个界面偏好（`theme`、`editorMode`、`verbose`、`autoCompactEnabled` 等）改以 `settings.json` 为准，`/config` 修改时同步写入，与官方互通（#914）。
- `/autocompact`（新别名 `/context-window`）改为档位滑块，见下文“上下文窗口”；设置仍保存在 `modelSettings.<模型>.autoCompactWindow`，已保存的值不受影响（#1016）。
- OpenAI provider 新增 `apply_patch` 工具，hooks 按文件以 Edit/Write 事件触发：已有的 `Edit|Write` hook 不用改；matcher 写 `apply_patch` 的 PreToolUse/PostToolUse/PostToolUseFailure hook 不再匹配，需改成 `Edit|Write`（#1000、#1002、#1004）。
- `-p`/SDK 的 team 负责人在 shutdown 请求后 15 秒没有任何团队活动时，强制停止剩下的 teammate、从 `config.json` 移除并正常退出，stderr 打印一行说明，不再挂起（#1014）。
- Terminal 工具改名为 `Tmux`：用户或 CLAUDE.md 要求「用 tmux」时模型直接用它，而不是在 Bash 里跑真正的 tmux。`Terminal` 保留为工具别名与旧权限规则名，旧规则与对话记录不用改；auto mode 下以旧名保存的 allow 规则同样暂时搁置（#1062）。
- Bash 里的 `tmux` 命令总在 Claude 自己的 socket 上运行，并以 `-f /dev/null` 启动、不读用户的 `tmux.conf`；Tmux 终端不再继承 `TMUX`、`TMUX_PANE`，不会在用户正在用的 tmux server 里开窗口（#1046）。
- 与官方 2.1.319 一样，`-p` 输入关闭后最多等后台任务 `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS`（默认 10 分钟，`0` 表示一直等），到时停止它们；被停止的 shell 通知模型，再跑一轮后退出，不再因守护进程占着输出管道而挂起（#1071）。
- `-p` 与 SDK（非交互）会话在支持 effort 的模型上默认 effort 为 `high`（ChatGPT 登录同样）；交互会话的默认值不变，`--effort`、`CLAUDE_CODE_EFFORT_LEVEL` 与 `modelSettings` 里的值仍然优先（#1097）。
- `claude web` 的 cookie 签名密钥、上次端口与密钥创建时间保存在 `~/.claude/web/server.json`（权限 0600）：不带 `--port` 重启时沿用上次端口（被占用则随机），已登录的浏览器不用重新登录；密钥与端口随 cookie 一起在 7 天后过期并重新生成，`--port 0` 仍强制随机端口，登录 token 每次启动都是新的（#1102）。此前每次重启都会让浏览器退出登录。
- 自定义 `ANTHROPIC_BASE_URL`、模型不是 Claude（如 `grok-4.7`）且未设置 `ENABLE_TOOL_SEARCH` 时，tool search 默认关闭、所有工具内联发送：只有 Anthropic API 会把 `tool_reference` 展开成工具定义，此前这类网关的模型加载工具后拿不到参数。网关能展开时设 `ENABLE_TOOL_SEARCH=true`（#1073）。
- `SearchMemory` 的 `limit` 上限由 50 改为 25，结果不再因超过 `maxResultSizeChars` 被存成文件（#1106）。
- OpenAI provider 默认只给模型 `apply_patch`，请求里不再带 Edit/Write（与 Codex 一致）；新设置 `openaiEditTools` 设为 `"all"` 恢复三个工具。Edit/Write 仍在工具池里，权限与 hooks 不变；只允许 Edit 的 agent 仍拿到 Edit；plan mode、记忆目录说明与 ToolSearch `select:Write`/`select:Edit` 改指 `apply_patch`，背景记忆提取、auto dream、session memory 也接受 `apply_patch`（#1159）。
- `bypassPermissions` 下删除命令只在可能落到受保护路径时才要求确认，与官方 2.1.322 一致：`rm *.log`、`rm -rf build/*`、`X=sub; rm $X/c.txt`、`cd sub && rm b.txt`、`xargs rm` 等不再被拦；`rm -rf "$X"/`、`rm -rf *`、`cd ~ && rm -rf .config` 仍要求确认；fork 额外保护的 `~/.config`、`~/.codex`、`~/.bashrc` 保留（#1167）。
- Bash deny 规则（如 `Bash(rm:*)`）现在也匹配包在 `$(…)`、反引号、`( )`、`{ }`、`<( )`/`>( )`、循环里的命令和带路径的 `/bin/rm`，此前这些在 bypass 下会直接执行、在默认模式下只询问；Write/Edit/`apply_patch` 遵守 Read deny 规则，`-p` 的 `permission_denials` 也列出 Read/Write/Edit 被规则拒绝的调用，与官方 2.1.322 一致（#1177）。
- Bash ask 规则（如 `Bash(rm:*)`）与 deny 一样匹配嵌套和带路径的命令，bypass 下 `/bin/rm f`、`echo $(rm f)`、`(rm f)` 也会询问，与官方 2.1.322 一致（#1201）。
- Bash allow 规则与官方 2.1.322 一致：匹配前剥掉 `command`、`command -p` 与 `noglob`，`[ … ]`、`[[ … ]]` 按 `test` 视为只读，`cd .` 不算换目录；`allow Bash(touch:*)` 时 `command touch f`、`[ -n x ] && touch f`、`cd . && touch f` 不再询问，`cd sub && touch f`、`command -v ls && touch f` 仍询问（#1270）。
- `noglob` 只当包装剥掉、不再按 `eval` 处理：`noglob ls`、有 `Bash(touch:*)` 时的 `noglob touch f` 直接执行，deny/ask 的 `Bash(rm:*)` 仍拦住 `noglob rm f`（含 bypass）；以 `&&`/`||` 结尾或双引号未闭合的命令按语法错误处理，即使有 allow 规则也会询问；结尾单个 `|` 不再强制询问。均与官方 2.1.322 一致，bypass 下判断不变（#1282）。
- Bash 判断的最后几处差异与官方 2.1.322 对齐：`echo a#b`、`echo 'x` 无规则时直接执行；`echo \`、`ls#x` 不再通过前缀 allow 规则；未闭合的 `$(`、`${`、`$((`、`$[`、`((` 以及 `rm ''` 在所有模式（含 bypass）都询问。2,879 组对照与官方的差异从 16 处降为 0（#1336）。
- 只读命令（`echo`、`ls`、`cd`、`cat`、`find`、`[ ]` 等）按解析后的词判断，同官方：引号或反斜杠转义里的 `;`、`&`、`|`、`#`、`\` 不再询问；路径里的 `%` 只在 Windows 上当作展开语法；修复 #1339 带来的回归，bypass 下 `x=$(ls | wc -l)`、`echo "a: $(ls | wc -l)"` 不再询问。新增 518 种写法中，fork 比官方多问的只剩 `cd ./sub && cat ../f`（#1343、#1344）。
- Bash 自动放行判断与官方 2.1.322 对齐（第二轮）：`[[ a && b ]]` 按一个测试判断；只含数字的 `$((…))` 先算出来，`echo $((1+2))` 不再询问；只读命令可以带安全的环境变量前缀（如 `CI=1`、`COLUMNS=80`）或 `command`/`builtin`/`timeout N`。以下情况改为询问：本会放行的命令放到后台（`&`）、写入路径里有命令替换或未知变量、`< 文件` 指向工作目录外、accept edits 下包在 wrapper 里或带选项的 `touch`；`getconf`、`info`、`pyright` 等不再算只读命令（#1276）。
- claude web 的 Hooks 对话框改为只读（与 TUI 的 `/hooks` 一致）：要新增或修改 hook，请直接编辑 `settings.json` 或让 Claude 改；`/api/ext/hooks` 的写入接口已移除（#1243）。

#### 安全

- hooks exec-form 命令注入（#850，见上）。
- Mods `http.fetch` 经 Unix socket 时拒绝跨源重定向，同源跳转照常跟随（#816）。
- claude web 的文件预览按返回的 MIME 类型判断，html、xml、javascript 一律以 `text/plain` 返回：此前只拦扩展名黑名单，工作区里的 `.shtml`、`.xht` 页面加载同源的 `.cjs` 脚本即可读会话列表、新建 `bypassPermissions` 会话（#1175）。
- MCP 两个工具规范化后同名（如 server `a.b` 与 `a_b`）时，`mcp_call` 拒绝执行并列出冲突的工具，MCP App 的确认框不会再显示一个工具却执行另一个（#1176）。
- 远程会话（CCR）的 session ingress token 只发给 CCR 代理地址，不再发给每个 HTTP/WS MCP server（包括仓库 `.mcp.json` 里的）（#1217）。
- claude web 的核准对话框显示完整的 Bash 命令，此前只显示第一行，`ls` 后面藏的行会一起被批准（#1213）；`/api/files` 在配置目录里只提供 `web/uploads` 与 `web/temp`，不再能取到 `~/.claude/web/server.json`（cookie key）、`.claude.json`、`.netrc`、SSH 密钥，被拒绝的 Read 也不能再预览（#1214）；格式错误的路径编码返回 400 而不是 500（#1215）。
- plugin 里指向 plugin 目录外的符号链接在缓存时丢弃，目录型 marketplace 原地加载的 plugin 也不再跟随指向 marketplace 外的链接，外部文件不会再进到模型（#1225）。
- `claude mcp list` / `claude mcp get` 在 stdout 不是终端时（`| cat`、脚本、CI）不再启动未经批准的 `.mcp.json` 命令（#1289）。
- PreToolUse hook 对 `apply_patch` 返回 ask 时，SDK 宿主按文件确认的每个文件都保留这个 ask，acceptEdits、bypass 与 allow 规则不能逐个放行（#1301）。
- 不带根的 Read/Edit deny/ask 规则（如 `./secret/**`、`.env`）在 shell `cd` 后仍按启动目录匹配；`cp`/`mv` 的来源按读取检查，含 `cd dir && …` / `pushd` 的命令按 dir 再查 deny，deny 规则同时检查符号链接解析后的路径；bypass 和 Bash allow 也不再绕过这些 deny（#1293）。
- Skill deny 规则匹配技能的所有可调用名称（调用名、正式名、frontmatter name、aliases，含 `x:*` 前缀规则），与官方 2.1.322 一致（#1297）。

#### 上下文窗口

- `/autocompact`（别名 `/context-window`）是与 `/effort` 同样的 ←/→ 滑块：`auto`，然后是 128k、200k、272k、500k、1M 中小于模型上限的档位，最后一档是模型上限本身（如 262k、872k）；已保存的非档位值保留自己的一档，`/autocompact 200k` 等文本参数照旧（#1016）。
- `claude web` 会话页、起始页与项目协调者对话的模型菜单新增「上下文窗口」行，档位同上，以会话级 flag 设置 `autoCompactWindow` 生效（起始页在新会话启动后应用），`get_settings` 的 `applied.autoCompactWindow` 报告它（#1016、#1018）。
- Claude 官方 API 用户都会读取 `models.list` 的 `max_input_tokens`，只用于内置表里没有的模型，`[1m]`/`[1M]` 开启 1M 的规则不变；Haiku 5.5 的上下文窗口为 1M，与官方 2.1.319 目录一致（#1016）。
- 自动压缩触发点保持固定缓冲：窗口 − 20k − 13k（#1016）。
- `CLAUDE_CODE_MAX_CONTEXT_TOKENS` 对 Claude 与 OpenAI 路径的所有模型强制指定上下文窗口（可调大也可调小），优先于 1M 判断、网关上报值与按模型的默认值，不再只限内部用户；`CLAUDE_CODE_AUTO_COMPACT_WINDOW` 与 `autoCompactWindow` 仍只能在其下调小（#1006）。
- 网关不返回 `usage` 时自动压缩不再以 0 token 的 usage 为锚点，长会话按估算正常触发压缩（#993）。
- 请求被 API 以 `prompt is too long` 拒绝时（自动压缩开启），先压缩一次再重试该回合，与官方 2.1.319 一致；此前回合直接以 `Prompt is too long` 结束（#1074）。OpenAI 与兼容网关的 `context_length_exceeded`、`exceeds the context window`、`maximum context length` 等超长错误按同样方式处理，不再每轮都报原始 400（#1075）。
- 连续三次压缩、每次都在上一次之后 3 轮内又满，回合以 `Autocompact is thrashing` 停止（`terminal_reason: rapid_refill_breaker`），不再一轮压缩一次地烧 token；写摘要的请求本身太长时多保留几轮最近原文、只摘要更早的部分，不再直接丢掉最早的对话（#1082）。
- 新增可选设置 `compact.keepRecentRatio`（0–0.5）：自动压缩从最后一轮往回原样保留累计约 `比例 × 有效窗口` 的若干轮，只摘要更早的部分，工具调用与结果不拆开；不设时仍只保留最后一轮（同官方），手动 `/compact` 与 `compact.mode: "codex"` 不变（#1258）。
- 压缩后重新列出可用 skill，并提醒模型还开着的 Tmux 终端（与官方 2.1.319 一致，#1080）；`compact.mode: "codex"` 与 Mod 改写的压缩保留 `ToolSearch` 已加载的工具（#1076）。
- `compact.keepRecentRatio` 的预算覆盖全部对话时仍至少留一轮带回复的内容给摘要，不再把保留段一起丢掉（#1304、#1313）。

#### OpenAI provider

- 新增 `apply_patch` 工具（只在 OpenAI provider 下启用，Claude 路径仍用 Edit/Write）：Codex 补丁格式，一次调用改多个文件；与 Codex 一样按文件顺序应用，某个文件对不上时停在那里，之前的文件保留，模型收到失败文件、已应用与未尝试的文件列表（#1150）；界面每个文件一行 `Update`/`Write`/`Delete`，移动的文件显示 `Update(旧路径 → 新路径)`（#1150、#1161）；权限上视为 Edit/Write 的别名：每个文件（含移动目标）按 `Edit` 的路径规则检查，与 Write 工具和官方一致；整工具的 deny/ask/allow（含 `--allowedTools`）新文件与移动目标看 `Write`、修改与删除看 `Edit`，任一文件 deny 即整体 deny，结果与分开调用 Edit/Write 一致（#1152）；确认框显示整个补丁，选项 2 切到 accept edits；Explore、Plan 与 verification agent 不能用。同一编码任务请求数 13 → 7（Codex 0.167.0 为 5），总 token 156k → 85k（#998）。
- `apply_patch` 的 PreToolUse、PostToolUse、PostToolUseFailure hook 按文件以等价的 Edit/Write 事件各跑一次（修改 → Edit，新增 → Write，删除 → 改为空内容的 Edit，移动 → 新路径 Write 加旧路径删除 Edit），按文件的 hook 可以阻止、拒绝或要求确认，任一文件被阻止则整个补丁不执行；PermissionRequest 与 PermissionDenied 每个补丁一次，`Edit`/`Write` matcher 也匹配，输入带 `file_path`（第一个文件）与 `file_paths`（全部文件）（#1000、#1002、#1004）。
- ChatGPT 登录时上下文窗口取账号模型目录的 `context_window`（如 gpt-6.1-sol 500k、gpt-6-luna 与 gpt-5.6-sol 272k），`[1m]` 取 `max_context_window`（872k）且不超过它；目录里没有的模型与 API key 用户保持内置值（#1011）。
- `/model`、`/effort` 与网页菜单只列 ChatGPT 目录给该模型的 effort 档位，显示并发送目录默认值，`ultra` 发送为 `xhigh`（#945）；ChatGPT 模型发现完成后重新解析默认模型，TUI 不再停在 `gpt-5.6-sol`（#941）。
- 状态栏 5 小时与每周额度来自响应的 `x-codex-*` 头；用完额度时显示 `You've hit your ChatGPT usage limit · resets <时间>`，不再是原始 429（#947、#978）。
- Read 读 PDF 与 `@` 提到的 PDF 以 `input_file` 发给模型（`@` 提到的 PDF 在 Claude 路径也改为 document）；SDK 传入的 `content` 来源 document 与 `search_result` 转成文字，不再让回合失败或被丢弃（#977、#979、#986）。
- ChatGPT 登录时 `ToolSearch` 加载的工具以 Responses 原生的 `tool_search_call`/`tool_search_output` 放进对话，顶层 `tools` 整个会话不变；此前每加载一个工具都改动 `tools`，下一个请求缓存命中为 0。同一场景 7 个请求的缓存命中由 0/7 变为 7/7；API key 与兼容网关保持原行为（#1023）。
- ChatGPT 登录的 `-p`/SDK 首个请求不再等 Codex Apps 列出约 430 个工具，App 在后台连接，首个请求前的等待从约 3.2 秒降到约 0.78 秒；第一轮就要用 App 时 `ToolSearch` 最多等 5 秒（#1022）。
- ChatGPT 登录在新安装上首次跑 `-p`/SDK（含 `claude web` 会话）时，首个请求会先等账号模型目录（最多 3 秒），不再用内置后备模型 `gpt-5.6-sol`；带 `--model` 时也会等，effort 与上下文窗口取自目录。已缓存目录时不等待（#1032、#1034）。
- 系统提示词新增一句收尾规则：结束编码任务前运行相关的现有测试并修好失败项，删掉自己产生的构建输出与临时文件，只留下任务要求的内容；去掉 fork 独有的 “When you have enough information to act, act…” 一段，Claude 路径的系统提示词由 6,046 降到 5,943 字符。来自公开基准的分析：领先的 CLI 在 SWE-bench Pro 上多跑测试、多做收尾（#1097）。
- OpenAI 路径的完整系统提示词精简（规则不变，去掉只适用于 Claude 的 fast mode 一行），首个请求 46,292 → 44,017 字符（官方 2.1.319 为 46,565）；Claude 路径不变（#1040）。
- 仍不启用 Bun 下的 Responses WebSocket：10 组对照中 WebSocket 的缓存掉线率 6.3%，SSE 为 4.1%，没有改善；剩余约 3–4% 的随机缓存掉线来自 OpenAI 后端路由，客户端无法修正（结论记在 #1023）。
- `compact.mode: "codex"` 的远程压缩在加载了 `session.compact` mod 时不再失败，`--continue` 后的自动压缩同样正常（#958）。
- `apply_patch` 遇到目录路径时该文件按普通失败处理并给出路径，前面的文件照常应用；首行带 BOM 的文件改完后保留 BOM（#1171）。
- 只给 `apply_patch` 时，`--disallowedTools Edit` 不再让已有文件无法修改；删掉文件全部行后得到空文件而不是 `\n`（#1207）。
- SDK 与 claude web 的宿主收到 `apply_patch` 的权限请求时，改为按文件以 Edit（修改、删除）/ Write（新增、移动）逐个询问，已被规则或模式允许的文件不再问，`PermissionRequest` hook 也按文件触发；宿主拒绝某个文件时，前面的文件照常写入并告诉模型哪个文件被拒；终端里的确认框不变（#1248）；被宿主拒绝的文件会按 Edit/Write 列在 SDK 结果的 `permission_denials` 里（#1254）。
- 通过 `--permission-prompt-tool` 的 MCP 工具确认时，`apply_patch` 同样按文件以 Edit/Write 询问；宿主改了某个文件路径时，该文件列入 `permission_denials`（#1292）。
- ChatGPT `-p` 的回复末尾带推理项时，`result` 取最后一个非推理文本块，不再为空（#1314）。

#### Agent 与 Teams

- headless leader 在 teammate 全部离开后退出；teammate 从 team 任务列表认领任务，启动时认领的任务会被执行；失败时离开 team，被停止的 teammate 保留成员资格以便恢复（#798、#799、#800、#801、#802）。
- 异步 subagent 的 `TaskStop` 能找到根任务；已结束的前台 agent 的子通知改投主线程，仍在运行的后台 agent 不受影响（#803、#804）。
- `-p`/SDK 的 `--agent` 应用该 agent 的 `tools`、`disallowedTools` 与 `Agent(type)` 限制（#867）。
- 给运行中的 agent 或 teammate 输入的消息切换视图后仍然可见（#825、#826）。
- Rewind 列表不再列出“背景 agent 已停止”通知（#865）。
- `-p`/SDK/web 中 teammate 的权限请求先走 PermissionRequest hook；普通 `-p` 随后拒绝并发出带 `agent_id` 的 `permission_denied`，`--permission-prompt-tool stdio` 时向宿主发带 `agent_id` 的 `can_use_tool`，不再挂起（#951）。
- SDK 用字符串 prompt 时，stdin 在第一个 result 后关闭不再提前结束团队，负责人等到 teammate 汇报（#972）。
- teammate 的回合以 API 错误结束时，空闲通知为 `idleReason: "failed"` 并带 `failureReason`，与官方 2.1.319 一致（#987）。
- tmux/iTerm 分屏 teammate 继承负责人的 `--mcp-config`、`--strict-mcp-config`、`--plugin-dir-no-mcp`、`--allowedTools` 与 `--disallowedTools`；负责人审批它们的 MCP 工具请求，查不到的工具回复拒绝而不是丢弃（#988、#995、#996）。
- `-p` 的 team 负责人在输入关闭后，等到没有 in-process teammate 仍在工作才注入 shutdown 提示，不再在 teammate 干活时就开新回合、看不到它们的汇报而盲目轮询（ChatGPT 下 team 运行的 token 曾是单人的 10 倍）（#1037）。
- coordinator 模式下 in-process teammate 使用 worker 的工具池，不再只有 Agent/SendMessage/Skill/TaskStop（#961）。
- 旧的 shutdown 批准不再结束其后重新启动的同名 teammate（#1168）；`--resume` 后 SendMessage 能找到命名的 agent（#1187）；没有 team 时广播的错误不再指向已移除的 `Teammate spawnTeam`（#1188）；workflow 脚本缺 `meta` 时说明 `export const meta` 必须在第一句（#1189）。
- teammate 在两次提示之间压缩时带上自己的对话历史，此前摘要的是空对话（#1195）；压缩后只重新告知 teammate 自己有的延迟工具，不再告诉它负责人的 `Goal` 再说不可用（#1196）。
- 并行的 TaskUpdate 不再互相覆盖 `blockedBy` 与 metadata（#1209）；`-p` 下 workflow 在后台等待上限被停止时会发出停止通知（#1210）；`/tasks` 不再把 @team-lead 算成运行中的 agent，恢复的 agent 不再被告知被移除的工具是因为 MCP 断线（#1211）。
- 负责人和队友在一轮进行中也能收到收件箱里的新消息，不必等这一轮结束；以 general-purpose 类型拉起的进程内队友不再附加与主提示词重复、且与 SendMessage 汇报冲突的 agent 提示词。ChatGPT 上同一团队任务 token 约少 14%（#1251）。
- 队友的拉起回执告诉负责人可以结束本轮、等队友汇报，负责人不再反复查看队友进度；进程内队友的回复只是成功发给负责人的 `SendMessage` 时，这一轮随即结束（Stop、TaskCompleted、TeammateIdle hooks 照常运行）；已完成且没有待办、没有未读消息的空闲队友收到关闭请求时直接同意，不再调用模型（#1257）。ChatGPT 上同一团队任务 token 再少约 25%，墙钟时间约多 6 s。
- 负责人在一轮中途读到的队友消息会推送给 stream-json 与网页，网页团队面板不再把已空闲的队友一直显示为工作中，重载后也能看到（#1262）；中途读收件箱时只把已送出的消息标为已读，读和标记之间到达的消息不再丢失（#1265）；新一轮开始时随提示一起读到的队友消息同样推送给网页（#1274）。
- 只有收件箱的主人（负责人的主循环或进程内队友自己的循环）会在一轮中途读取队友消息，子代理、workflow agent 和查看队友时的负责人不再截走汇报（#1325）；队友给 `main` 的汇报与给 `team-lead` 一样结束本轮（#1305）；队友还有后台 shell/终端在跑或持有进行中的任务时，进度汇报不会结束本轮（#1326）；收件箱轮询不再重叠、标记已读后才继续，汇报不会重复送达且保持队友消息格式（#1327、#1328）；团队建立前发出的消息随任务一起移入团队收件箱（#1324）；队友或其它会话的消息不再成为会话的 `last-prompt`（#1294）。
- 进程内队友状态变化（空闲、恢复工作、结束）发出带 `is_idle` 的 `task_updated`，网页团队面板随即显示空闲，不必等负责人读到空闲通知（#1330）。

#### 启动、退出与 SDK/headless

- 不带 `-p` 的非交互运行恢复终端模式，`-p` 启动期间 Ctrl+C 有效；headless 中逃逸的错误打印并以 1 退出，不再挂起或静默退出 0；一个 cleanup 失败不再跳过其余 cleanup 与会话落盘；OpenAI provider 不再预连 `api.anthropic.com`（#805、#806、#807）。
- `-p`/SDK 只在确有 shell 运行时才等待 shell 结果，退出比官方更快；中断工具时不再在 `result.errors` 泄露 abort 堆栈，也不再列入 `permission_denials`；`--json-schema` 撞上 Stop hook 上限时 result 不再为空；前台与嵌套 agent 的 task 事件（`task_updated`、`parent_task_id`）与官方一致（#869–#873）。
- 网关回复缺少 `usage` 时 `/model` 校验不再崩溃（#830）。
- OAuth 路径的 User-Agent 与 stainless 版本同步官方 2.1.318，`/api/oauth/*` 补 User-Agent；Codex 客户端版本 0.166.0。
- ChatGPT 登录启动时不再等用量查询（#838）。
- `-p` 回合执行中收到外部 SIGINT 时，最多等 1 秒写出该回合的 result 再退出（#973）；加载了 Mod 时在首个请求前收到 SIGINT 只结束本回合（`terminal_reason: aborted_streaming`），SessionEnd 照常执行（#948）。
- 退出时连同 `timeout`、`setsid` 等在自己进程组里的 shell 子进程一起结束（#952）。
- 串流在完整的 tool_use 之后断开时不再走非串流回退（工具会执行第二次），保留已收到的部分并显示 `API Error: Connection lost mid-response.`（#990）；流式回退的结果不再被之后的流事件抹掉（#957）。
- SDK `reload_plugins` 支持 `add_plugins`（绝对路径的本地 plugin 目录），`system/init` 与 `reload_plugins` 的 `plugins[]` 带 `version`（#954）。
- `--debug-file` 不可写（路径不存在、是目录、`/dev/full`）或 `CLAUDE_CODE_DEBUG_LOGS_DIR` 无效时不再在启动时退出，与官方一致（#1192）。
- Grep 计数模式只搜一个文件时显示 `path:count` 与正确的总数，此前显示 `Found 0 total occurrences`（#1172）。
- 退出时结束仍在运行的 hook 命令及其进程组，不再留下子进程（#1295）。
- `-p`/SDK 的 `task_notification`、`task_updated` 系统事件一入队就写出，不再等这一轮的下一条消息（#1316）。
- SDK 一次送入多条输入时，slash 命令不与前后的 prompt 合并，单独执行一轮，与官方 2.1.322 一致（#1307）。
- `user-invocable: false` 的技能被用户直接调用时，`-p` 输出说明文字，TUI 显示为结果行（#1299）。

#### TUI

- spinner 从回合开始就显示用时与 token 数，与官方一致（#886）。
- Ctrl+O 切换 transcript 不再报 “Rendered fewer hooks” 崩溃（#835）。
- bash 模式 Tab 补全只在本地执行的会话中生效（#811）。
- 选择器 Tab 前进期间输入的按键留给下一个字段；plugin 选项 ↓ 后立刻 Tab 不再用旧选项（#892）。
- 串流时 REPL 只在出现完整新行时重绘，600 token 串流的 CPU 从约 22% 降到约 11%（官方约 12%）（#910）。
- `/rewind` 后 `/branch` 只保留当前对话（与官方 2.1.319 一致）；rewind 列表里贴了图的消息显示文字而不是 `(no prompt)`（#984、#985）。
- Bash 工具的 `< /dev/null` 作用于整条命令，`read`、`input()` 不再卡住；`!` 不再被转义成 `\!`（#991、#992）。
- `ls -la /tmp` 的权限提示显示 `/tmp` 而不是 `//tmp`（#967）。
- Tmux 终端在两次轮询之间输出太多时把新输出并入最后一块（上限 800 万字符），不再丢掉最早的输出导致全屏程序只剩半个画面（#1077）。
- `/model` 选择器选中后立即关闭，输入数字再按 Enter 不再存成 Default 而画面显示另一个模型（#1231）。
- Mod 注册 `prompt.autocomplete` 时，终端输入的补全列表也显示 Mod 提供的行（50 ms 防抖，不增加输入延迟），Tab 采用；没有注册时行为不变（#1309）。

#### hooks、权限与 plugins

- `--fork-session`（TUI、`-p`/SDK）与 `/branch` 触发的 SessionStart hook 的 `source` 改为 `fork`，`session_id` 为新会话，matcher 可写 `fork`，与官方 2.1.319 一致（#1009）。
- async hook 的 stdin EPIPE 被处理，回调 hook 的错误相互隔离，plan 文件只匹配本会话的文件（#808）。
- async hook 完成后报告真实输出，不再显示 “Output truncated (0KB total)”（#852）。
- 能加载带新来源类型的官方 marketplace；`plugin validate` 在 `plugin.json` 未写 `types` 时使用 `types/index.d.ts`，不再误报（#851、#853）。
- plugin 的 `workflows/` 目录按 `plugin:name` 加载（#854）。
- plugin skill 的 frontmatter `hooks:` 生效（#965）；会话中途新建的 `.claude/settings.local.json` 会被读取（#966）。
- PostToolUse hook 把 MCP 输出改写成对象时，模型收到它的 JSON 文本，工具调用不再报错（#959）。
- auto mode 分类器在网关回复缺 `usage` 时不再报 `temporarily unavailable`（#917）。
- `/plugin` 的 Configure options 里 Tab 能到下一个字段，Esc 显示 “Configuration cancelled.”；配置对话框打开期间不再报缺少 options（#920、#939、#943）。
- marketplace 里一条无效的 plugin 条目不再让整个 marketplace 无法加载，该条目安装时报官方的 `This plugin's marketplace entry is invalid`；`plugin install` 拒绝 `../evil` 这类无效 plugin id（#1180、#1181）。
- 多个进程同时写 `settings.json` 与 `installed_plugins.json`（如并行 `plugin install`、会话内 `/model` 与外部安装同时写）时加跨进程文件锁，并在磁盘上的最新内容上合并，不再丢 `enabledPlugins` 条目（6 个并行安装：修复前 3–4/6 启用，修复后 6/6）；无法使用的设置文件仍拒绝写入、保持原样（#1182）。
- 设置文件写锁的后续：外部修改等待 ConfigChange 审阅时再写设置不再丢掉这次外部修改和会话自己上一次的写入（#1203，#1199 引入）；多个进程同时加 “always allow” 规则不再丢规则（#1204）；不再把旧的 `enabledPlugins` 写回，锁等待上限 1 秒（#1221）；并行 `plugin enable/disable/uninstall` 不再互相覆盖（#1206）；并行 `claude mcp add` 不再丢 server（#1216）。
- hook 启动后台子进程（如 `sleep 300 & echo started`）时不再让工具调用一直挂住，hook 的 `timeout` 也能结束它（#1223）。
- 基于文件的 skill 不再每次询问权限，同名 skill 只列一次，被 hook 拒绝的 Read/Grep 显示原因（#1224）；`plugin marketplace update` 批量更新失败时如实报错，`plugin update` 接受不带 marketplace 的名字，带 BOM 的 manifest 能读取（#1226）。
- PermissionRequest hook 返回 allow 且 `updatedInput` 为空对象时沿用原输入（#1302）；UserPromptSubmit hook 拦下的消息经 Mod 返回时不再重复显示警告（#1303）。
- plugin MCP / LSP 配置里的 `${user_config.x}` 套用声明的默认值，未设置的可选项替换为空字符串（#1298）；`--plugin-dir` 载入的 plugin 名称为空或含 `@`、`:`、`/`、`\`、空白、控制或不可见字符时按 manifest 校验错误跳过，规则与错误文字同官方（#1300）。

#### Mods 与 channels

- `memory.extraction: everyTurns` 不再从频道消息开启的回合提取 memory，下一个输入回合的提取范围也从最后一个频道回合之后开始（#1008）。
- loader 接受官方可加载的社区 mod 写法：matcher 简写 `{ command }`、helper 参数 `$`、module graph 上限 4096 文件、`var` 声明与条件式 `let` 函数、循环或函数计算出的 matcher；72 个社区 mod 的 validate 由 39 个通过变为全部通过（#844、#845、#846、#849、#879）。
- Mod hook 失败显示在 TUI transcript，不再写 raw stderr（#847）；一个 Worker 崩溃不再刷出连锁警告（#896）。
- 流式中断时 generator 不结束只放弃该次调用，Worker 保留（#837）；environment `activeCalls` 按环境与调用区分，`http.fetch` 透传 `socketPath`（#809）。
- 本会话监听的 channel 的 reply 工具不再藏在 ToolSearch 后面（#848）。
- Mod hook 底下的宿主工作（子代理、in-process teammate）不再被 hook 的 state 快照覆盖，计数类状态与官方一致（#942）；`turn.step` 接受本 fork 的 effort 档位 `none`、`minimal`、`ultra`（#950）。
- stream-json 中 `$.ui.toast`、`$.ui.status` 以 `system/ui_toast`、`system/ui_status` 发出（#922）；`initialize` 与 `reload_plugins` 的回应列出 Mod 自己的命令（#926、#974）；Mod hook 抛错以 `ui_log` 发给客户端（#975）。
- SQLite 记忆模式下，频道消息开启的回合不再重新召回 memory（#981）。
- 多行 `$.ui.status` 压成一行显示，不再盖住输入框（#1178）；`tool.call` 返回形状错误时说明具体错在哪里（#1179）。
- 主线程卡顿（大段粘贴、重绘、GC）不再让已经回复的 mod hook 被判超时：计时器迟到时补回一次迟到的时间，超时值不变；同时修好 `VimTextInput.modsFlow` 的偶发失败（#1191）。
- 被取消的 hook 能关闭自己的面板；`session.start` 等待时第一条提示不再消失；中断的 mod 命令保留在记录里（#1229）。
- 取消之后才发起的 `ui.status`、`ui.toast`、`state.*`、`store.*` 调用不再因已中止而失败，hook 的 `finally` 可以收尾；取消前已在执行的调用照常中止（#1308）。

#### MCP

- MCP Apps 发布验证修复（#1160）：`mcp_call` 按工具所属的 server 精确选连接，server 名含 `__`（如 `w` 与 `w__x`）时不再把 `mcp__w__x__y` 发到 `w`；`mcp_status`、`/mcp` 与 `/plugin` 也只列该 server 自己的工具，`w` 连上或重连时不再把 `w__x` 的工具从会话里移除（此前模型拿不到它们）；此前 `claude web` 里两个 server 的页面都可能不经确认运行对方的同名破坏性工具。没有 `ui://` 界面的只读工具与只给页面用的工具也直接执行，不再总是确认；页面收到的 `tools/call` 结果是 MCP 的 `content` 数组，不再是 CLI 给模型的字符串。
- MCP Apps（对照官方 2.1.322）：设置 `CLAUDE_CODE_MCP_APPS_HOST` 时 initialize 声明 `io.modelcontextprotocol/ui` 扩展；工具的 `_meta.ui`（只接受 `ui://`，最大 4 KB）出现在 `mcp_status`，system init 增加 `mcp_tool_ui_meta_v1`；`visibility` 不含 `"model"` 的工具不再发给模型；`ListMcpResourcesTool` 不再列出 `ui://` 与 MIME 为 `text/html;profile=mcp-app` 的资源。`claude web` 在工具卡片下渲染 `ui://` 资源：sandbox iframe、按资源声明的 CSP 收窄（未声明时不能联网），`tools/call` 只能调用同一 server 的工具，只给页面用（`visibility: ["app"]`）或只读的工具直接执行，其他先确认（#1120、#1121）。
- `/mcp` 详情页显示失败 server 的原因（#1290）；stdio MCP server（含 plugin server）在同一进程上完成 `server/discover` 探测，每次连接只启动一次，探测失败时以旧握手重启一次，与官方 2.1.322 一致（#1311）。

#### claude web

- 中间栏在 Mod 画布分页、文件预览之间切换时，Mod 的 Client 保持运行，展开状态和未提交的输入不再重置（#1010）。
- 输入框参照 dsh web 重做：`+`、模式、模型与发送收进同一张卡片，窄屏只保留模式图标，菜单在手机上不出屏（#894）。
- 选中消息或其中一段可引用回复，以 Markdown `> ` 引用块发送；会话、项目协调者、项目任务与子代理对话都支持（#898）。
- cwd 标签打开会话目录，文件预览可“本地打开”和“打开所在目录”，只对本机浏览器开放，服务端只允许会话内路径（#900）。
- 文件预览旁的对话区可拖动调整宽度，输入框控制行不再换行（#904）。
- 立即发送与 TUI 一致：运行中的 Bash 转到后台，消息随工具结果送出（#882）。
- Agent Teams 待办与 Status 读共享任务列表，teammate 完成的任务不再停在 0/N（#885）。
- 默认权限模式显示为 “manual mode on”；审批框发送后立即接管按键；Files 只列出已应用的编辑；工具错误去掉 `<tool_use_error>` 包装；最近卡片摘要裁到三行；协调者 Agent 调用失败显示为失败的工具；小 token 数格式化；Status 统计运行中的后台任务（#855–#862）。
- 打开并接入运行中的未命名会话、关闭时结束挂起请求、接入失败后恢复；多选 @ 时先打开第一个；一次只接一条 socket，连接中发送的消息不丢失；404 按状态码判断（#810、#813、#817、#823）。
- 网页显示 Mods：右侧 Status 面板的 Mods 页签列出状态条目与面板，“Open on canvas” 把面板放进中间栏页签；输入框上方的 band 与 toast；`ui.render` hook 改写的对话行；输入框的改写、补全、装饰与 Mod 命令；Client 代码在独立来源的沙箱 iframe + Worker 里运行，不能联网和 `eval`，2 秒无心跳即停止（#922、#924、#926、#930、#932–#936）。
- 没有 LibreOffice 时 PPTX 在浏览器里直接画出幻灯片（新依赖 `@aiden0z/pptx-renderer` 1.4.0，不加载外部媒体，链接只保留 http/https/mailto）；PDF 与幻灯片可以选中文字评论，幻灯片也能放标记（#909、#918）。
- 起始页的模型标签显示未选模型时会话实际使用的模型（#946）。
- 每个会话选的模型、effort、上下文窗口和权限模式保存在服务端（`projects.sqlite` 的 `session_settings`），刷新页面、新开标签页或空闲断开后恢复会话都按原来的选择继续；断线期间改的选择在重新接上仍在运行的进程后补发；ChatGPT 下 `get_settings` 回 `effort: null` 时不再显示旧的 effort（#1083、#1085）。
- 刷新时回合仍在运行的会话显示到目前为止的输出并继续接收；被其他标签页锁住的会话在那个标签页关闭后自动接管；协调者进程重启后重新应用上下文窗口（#1087、#1088、#1089）。
- 在会话里输入 `/clear`、`/reset` 或 `/new` 时，页面在同一目录用同样的模型、effort 和权限模式打开新会话；此前命令交给 CLI，进程换到新的 transcript 而页面与服务端没有跟上，刷新后清空后的对话不见、恢复时被丢出模型上下文。项目协调者里改为显示提示（#1098）。
- 链接 `#s=<id>` 指向不在侧栏最近 200 条里的会话时，只要 transcript 存在就直接打开，不再退回起始页（#1099）。
- 连接意外断开（不是服务端主动关闭）时页面以退避方式自动重新接上，持续约 3 分钟；进程已不在时对话转为只读并提示 “Disconnected… send a message to continue”，发消息即恢复，不再显示 “The session ended.”；串流中途断开时回复只完成一次（#1101）。
- 会话进程退出时错误框显示退出码与最后一行 stderr，不再只有 “The session ended.”（#1052）；未选模型的新会话在 init 之前显示服务端的起始模型，不再显示目录默认的 Opus 5.5（#1056）。
- 项目视图中 teammate 的权限请求显示在协调者的批准框；协调者第一轮前修改项目设置不再导致会话无法恢复（#963、#969）。
- 网页上选 “Deny and tell Claude what to do instead” 会像 TUI 的 No 一样中断本轮（worker 的拒绝不中断）（#1234）；Hooks 对话框改为与 TUI 的 `/hooks` 一样只读：按事件与来源列出 hooks，提示去改 `settings.json` 或让 Claude 改，不再提供新增、编辑、删除与全部停用，对应的 `/api/ext/hooks` 写入接口返回 404（#1243）；此前保存时会清掉在 claude web 之外写进 `settings.json` 的 hooks（#1235、#1238）；扩展与设置对话框打开时重新读取设置（#1235）。
- 每轮回复下方显示该轮用了多少 token（如 `22k tok`），悬停显示输入、缓存读、缓存写与输出；即时、刷新与从历史重新打开时数字一致，Claude 与 ChatGPT 模式都适用（#1247）。
- 输入框在 @ 补全选中、Mod 改写提示或采用 Mod 行之后立即移动光标，不再因晚到的一帧取消下一次全选而清空输入框（#1280）。
- “总是允许”选项按规则保存位置显示（本会话 / 本项目 / 所有项目），核准后切换模式时顶部模式提示随之更新（#1319、#1320）；`apply_patch` 卡片列出每个文件的 diff，实时与重载后一致（#1321）；Mod 补全行可用方向键、Enter/Tab、Esc 操作，只显示当前输入对应的行（#1310）。
- `claude web` 收到的 `--plugin-dir`、`--plugin-url`、`--plugin-dir-no-mcp`、`--settings`、`--setting-sources`（写在 `web` 前后均可）转成绝对路径传给它启动的每个会话；此前会话不会加载这些插件和设置（#1335）。
- `/release-notes` 等本地命令的输出在网页里按 Markdown 显示，同 TUI（#1352、#1353）。
- 网页命令面板可以输入 `/reload-plugins`，与 Plugins 面板一样重新加载 plugin，并在对话里显示加载结果；`/status`、`/diff`、`/tasks`、`/bashes`、`/workflows`、`/resume`、`/continue`、`/help`、`/export` 打开对应的页面面板或下载，不再提示 "isn't available in this environment"（#1355、#1356）。

#### 文档、网站与基准

- GitHub Pages 项目网站（<https://esonhugh.github.io/claude-code/>，源码在 `site/`）：首页功能导览、全部 `docs/features` 文档、基准结果页与带脚本场景的网页界面演示；`dev` 改动 `site/`、`docs/features/` 或 `web/` 时自动重新部署（#1065、#1066、#1067、#1068）。
- 仓库内的基准套件 `bench/`（`bun bench/cli.ts`，文档 `docs/features/agent-bench.md`）：多个 CLI × Claude / ChatGPT 账号跑同一批任务，每格至少 3 次交错运行、全新 HOME、禁用网络搜索、原始日志只追加；公开基准（Terminal-Bench 2、SWE-bench Pro、SpreadsheetBench）带防污染扰动，所有 CLI 都在任务容器里运行（#1054、#1058、#1060、#1069）。
- 缓存命中与用户体验基准 Wiki 页（Cache-Benchmark）：所有 CLI × 账号的完整指标、API 等价花费、散点图与 oh-my-pi、dsh 的结果（#1030 等）；fork 介绍与使用文章 `docs/articles/why-this-fork.{zh-TW,en}.md`（#1045）。
- Cache-Benchmark 页新增第 12 节「公开基准：通过率与花费」：20 道公开题 × 15 个 CLI × 账号格 × 原版与扰动版各 3 次（1,800 次 run）的通过率、token、命中率与 API 等价花费散点图；`bench/lib/chart.ts` 的散点图支持以通过率为纵轴（#1092）；同一节与网站 `/benchmark` 页加入 dsh、opencode 领先原因的分析（#1093、#1095）。
- 网站与 Wiki 支持简体 / 繁體 / English：语言切换、首页、演示与基准页（含散点图 iframe）三种语言；每篇功能文档的简介与功能索引页有英文与繁体版本，正文仍为简体（#1122、#1123、#1127、#1128）。
- 网站首页导览的七个场景（accounts、goal、teams、tmux、mods、context，新增 peers）改为在 tmux 里跑真实 `built-claude` 的录制回放（`site/record/`，简 / 繁 / EN 各一份），按真实终端的方式重放画面；Goal 场景由 Claude 用 `Goal` 工具设定目标，accounts 场景按新的 `apply_patch` 每文件一行显示重录（#1133、#1138、#1141、#1144、#1147、#1156）。
- `bench/` 新增 FrontierHarness v1.0 任务集（21 道 Terminal-Bench 2 + 9 道 DeepSWE，独立 verifier 容器断网判分）与 `fork-claude-key-medium` 格；Cache-Benchmark 第 13 节与网站 `/benchmark` 取其中 20 道 Terminal-Bench 2 题：claude-sonnet-5-5、effort medium、每格 3 次，fork 与官方 2.1.322 通过率均为 75.0%（45/60），每题约 94k token，命中率 91.6% 对 90.9%（#1124、#1125、#1129、#1130）。

#### 记忆

- SQLite 记忆模式首次建索引不再是平方级：从没索引过的文件不再逐个 `DELETE`，改动按 500 个文件一批写入；10,000 条记忆删掉索引后首个请求的首 token 时间 28.2 s → 2.6 s（#1105）。
- 自动召回与 `SearchMemory` 在匹配程度相同时，保存日期新的记忆排在前面（同一天内仍按 bm25），`SearchMemory` 结果标出 `(saved YYYY-MM-DD)`（#1106）。
- `claude web` 的记忆对话框能搜到全部记忆文件（此前只列最新 200 条），会话搜索为每个匹配的会话各列一行，不再被一个长会话占满（#1108）。
- 召回或 `SearchMemory` 按需建好的 SQLite 索引算作已建立：`/memory` 不再显示 `not built yet`，启动时不再提示运行 `/setup-memory-db`，网页记忆对话框显示索引的文件与分段数，英文界面不再显示成 `307 个File`（#1163）。
- 多个会话同时索引同一个新记忆文件时不再重复写入（6 会话 × 3 轮：重复文件 30 → 0）；SearchMemory 查询里带 NUL 不再失败（#1170）。
- 记忆目录里指回自身的符号链接不再让会话卡住约 90 秒后 OOM（两个链接时 89 s OOM → 5.7 s 完成），单个自环不再清空索引，损坏的索引会自动重建（#1205）。
- 另一个会话持有记忆索引写锁时，`claude web` 服务和 TUI 不再卡住最多 5 秒：写入改为立即失败后异步重试；网页记忆对话框里不存在或空的 CLAUDE.md 会说明没有内容，不再显示像是一直在加载的空白框（#1350、#1351）。

#### 系统提示词

- 系统提示词环境段去掉 "Claude Code is available as a CLI…" 一行；Fast mode 提示在 `-p`/SDK 会话中不再出现（#1110、#1111）。
- Memory 段规则改为更短的写法（2,079 → 1,614 字符），规则内容不变，记忆提取 prompt 共用同一组文字（#1112、#1113）。
- full prompt（OpenAI 路径与非 lean 模型）去掉外部版 `# Output efficiency`（"Be extra concise"）（#1112、#1113）。
- `-p` 系统提示词：Claude 路径 5,673 → 5,201 字符，OpenAI 路径 10,312 → 9,305 字符。skill 描述上限保持官方的 1536：曾试过 512，会截掉 docx/docs、两种浏览器等 skill 之间的分流说明，已改回（#1119）。skill 触发、记忆基准（9/12 对 9/12）与 ChatGPT 编码题（9/13 对 9/13）与精简前一致。

#### 基准

- `bench/` 的 `task.json` 新增 `sessions`（每个提示起一个新 CLI 进程，依次跑在同一 HOME 和工作区）与 `seedMemory`（预置 auto memory），新增 7 个记忆任务（最多 10,000 条记忆）与 SQLite / effort high 的新格（#1104）。

#### 构建与 CI

- 构建按源文件缓存 React Compiler 输出，`make build` 第二次起约 25 s；e2e 每个 job 只构建一次，单测按实测耗时分 5 片；合并进 `dev` 时自动关闭关联 issue，`automerge` 标签在 CI 全绿后自动合并；PR 模板与 `bun run check:changed`（#821）。
- PR 关键路径缩短，没拿到 runner 的 job 自动重跑，release 与源码检查并行构建（#814）。
- `claude sandbox install` 在 Windows 上创建沙箱用户的 profile，首次会话不再因 30 s 的 WFP 检查超时失败（#791、#819）。
- Windows 沙箱 e2e 收尾删除临时目录时与其它 Windows 脚本一样重试，仍被占用时列出占用进程并失败（#1263）。
- 去掉未使用的 devDependencies `webcrack`、`restringer`：其依赖 `isolated-vm` 在 Node 26 上让 `bun install` 失败；需要时用 `bunx` 临时获取（#1135、#1136）。
- web e2e 在 Linux、macOS、Windows 上覆盖系统打开程序（#908）；修复 `workflowPrefixStagger`、`PluginOptionsDialog`、`ModsPane` 与 `print.sdkControlRequests` 的负载竞态（#919、#920、#928）。

### 测试覆盖

- 11-05 全面测试（PR #812、#818）与 11-06 全面测试按子系统分六条线并行：TUI、Mods 与 channels、SDK/headless、Agent/Teams、plugins/hooks、claude web；每条线第一轮发现的问题都开 issue 并修复，第二、三轮在合并后的 `dev` 上用重建的 binary 复测，均无新问题。报告在项目共享目录 `regression/*-1106/report.md`。
- TUI：tmux 驱动，与官方 2.1.318 对照，第三轮 35/35 通过。Mods：72/72 社区 mod validate、repro mod、band/pane/status/toast 与 fakechat 频道插件。SDK/headless：TS SDK 0.3.318 33/34（剩余 1 个是 harness 超时，官方相同）、Python SDK 0.2.178 8/8、CLI 参数矩阵 57 例无差异。Agent/Teams：14/14。plugins/hooks：第三方 plugin 16/16，192 个 `plugin validate` 与官方只差 4 个保留名规则。claude web：e2e 28/28，真实模型的项目并行 worker 与 Teams 待办。
- 项目回归项：外部 SIGINT 时 SessionEnd hook 执行、`CI=true` 无凭证 `claude -p` 报错退出、team shutdown 后成员从 `config.json` 移除，均在重建的 binary 上通过。
- 11-06 至 11-07 按子系统交叉组合做了 Round 2–6 回归（长会话 × Mods、OpenAI × web/TUI/Mods、Teams × 权限 × 退出、MCP × hooks、channels × memory、files × resume × providers、TUI × Bash × 网关、teams × OpenAI × MCP × hooks），每个修复都用重建的 binary 实测并与官方 2.1.319 对照；OpenAI 路径的 `apply_patch`、ChatGPT 上下文窗口与上下文档位用真实 ChatGPT 登录与容器 OAuth 验证。报告在项目共享目录 `regression/round{2..6}-1106/`、`regression/context-window-tiers/`。
- 11-07 缓存命中与用户体验基准（`dev` `17abdd1`，301 次真实 run，对照官方 2.1.319、Codex 0.167.0、pi 1.5.0）：Claude 侧命中率 87.9% 对官方 86.5%、总 token 少 6%、会话内缓存失效 0 次，续接与压缩前后一致；ChatGPT 侧命中率 81.9%（Codex 93.0%，差距在新会话首请求），总 token 与 Codex 相当（2.7 小时会话 367k 对 344k）。结果见 `docs/features/cache-benchmark.md`（Wiki 页 Cache-Benchmark）；基准中发现的两个 ChatGPT 侧问题已在 #1026、#1027 修复，见上文 OpenAI provider。
- 11-07 修复后重跑（346 次真实 run，每格 3 次，新增 opencode 1.19.5 与 Lean 证明、研究题，同时段对照修复前 `17abdd1`）：ChatGPT 侧命中率 85.3%（修复前 83.8%，Codex 88.8%，opencode 89.2%，pi 84.0%），差距集中在短任务；`ToolSearch` 加载后下一个请求 7/7 命中（修复前 1/7）；ChatGPT `-p` 启动到首个请求 0.66s（修复前 3.11s）；Claude 侧命中率 87.1% 对官方 87.3%、总 token 少 10%。重跑中发现的新安装首次 `-p` 用后备模型问题由 #1033、#1035 修复。结果见 Wiki 首页「缓存命中 / Cache hit」与 Cache-Benchmark 页。
- 11-09 发布前复验（`dev` `f3fd5cc`，`make build` 重建的 binary，两轮，第二轮绑 2 核、全新 HOME）：外部 SIGINT 时 SessionEnd hook 执行（`reason: other`）；`CI=true` 的 `claude -p` 无凭证 0s、Bedrock 3s、Vertex 2s、无效 token 0s 均 rc=1 退出，网关连不上时重试约 3 分钟后 rc=1（与官方相同）；team shutdown 后 `removeTeammate` 把成员从 `config.json` 移除（2 → 1）；`make release-check` 通过。
- 11-10 合入 #1095、#1100 后在 `dev` `899496c` 重建 binary 再跑两轮（第二轮绑 2 核、全新 HOME），三个项目回归项结果同上；`make release-check` 通过。
- `src/constants/prompts.test.ts`（环境段、OpenAI compact 不含 Output efficiency）、`src/memdir/memoryTypes.test.ts`（规则文字与 2.1.311 布局、长度上限）、`src/tools/SkillTool/prompt.test.ts`（1536 字符截断）。
- `src/memdir`、`src/tools/SearchMemoryTool` 的新测试：同样匹配的记忆按日期新→旧排序、结果带日期、`limit: 50` 被拒；网页记忆搜索测试覆盖列出全部记忆文件与每个匹配会话各一行（#1104、#1109）。
- 11-11 合入 #1104–#1114 后在 `dev` `10cc499` 重建 binary 再跑两轮（第二轮绑 2 核、全新 HOME），三个项目回归项结果同上；`make release-check` 通过。
- 11-11 合入 #1119、#1121 后在 `dev` `569bd4c` 重建 binary 再跑两轮（第二轮绑 2 核、全新 HOME），三个项目回归项结果同上；`make release-check` 通过。
- 11-11 合入 #1150、#1152 后在 `dev` `419fee4` 重建 binary 再跑两轮（第二轮绑 2 核、全新 HOME），三个项目回归项结果同上；`make release-check` 通过。
- 11-11 合入 #1164 后在 `dev` `f507645` 重建 binary 再跑两轮（第二轮绑 2 核、全新 HOME），三个项目回归项结果同上；`make release-check` 通过。
- 11-12 合入 #1159–#1199 后在 `dev` `4c66920` 重建 binary 再跑两轮（第二轮绑 2 核、全新 HOME），三个项目回归项结果同上；另查既定设计：bypass 下 `rm *.log`、`rm -rf bd/*` 照常执行、`rm -rf ~` 仍确认，`Bash(rm:*)` 拒绝 `/bin/rm`、`$(rm)`、`(rm)` 等 36/40 种写法（`eval`、`find -exec`、`xargs -a`、`unlink` 与官方一样不拦），Read deny 挡住 19 个读取，无效的 managed-settings.json 被忽略、CLI 照常运行，OpenAI 请求默认只带 `apply_patch`、`openaiEditTools: "all"` 时带 Edit/Write/`apply_patch`；`make release-check` 通过。
- 11-12 合入 #1202–#1232 后在 `dev` `801eb85` 重建 binary 再跑两轮（第二轮绑 2 核、全新 HOME），三个项目回归项与上面的既定设计检查结果同上；`make release-check` 通过。
- 11-12 合入 #1236 后在 `dev` `98d359b` 重建 binary：`web.binary.test.ts`（Chromium 驱动 `claude web`）29/29 通过，再跑两轮（第二轮绑 2 核、全新 HOME），三个项目回归项与既定设计检查结果同上；`make release-check` 通过。
- 11-12 合入 #1240、#1241 后在 `dev` `c6a6c4b` 重建 binary：`web.binary.test.ts` 29/29，两轮回归、既定设计检查结果同上；`make release-check` 通过。
- 11-12 合入 #1244 后在 `dev` `ced5f33` 重建 binary：`web.binary.test.ts` 29/29（含只读 Hooks 对话框），两轮回归、既定设计检查结果同上；`make release-check` 通过。
- 11-12 合入 #1249、#1250 后在 `dev` `ac087cc` 重建 binary：`web.binary.test.ts` 29/29，两轮回归、既定设计检查结果同上；`make release-check` 通过。
- 11-12 合入 #1253 后在 `dev` `e8ba5b6` 重建 binary：`web.binary.test.ts` 29/29，两轮回归、既定设计检查结果同上；`make release-check` 通过。
- 11-12 合入 #1255 后在 `dev` `df44039` 重建 binary：`web.binary.test.ts` 29/29，两轮回归、既定设计检查结果同上；`make release-check` 通过。
- 11-12 合入 #1259、#1261 后在 `dev` `e11d5bf` 重建 binary：`web.binary.test.ts` 29/29，两轮回归、既定设计检查结果同上；`make release-check` 通过（之后的 #1264、#1266 只改 e2e 脚本与测试，#1266 新增的用例在修复前 3/3 失败、修复后 3/3 通过）。
- 11-12 合入 #1271 后在 `dev` `31bc076` 重建 binary：`web.binary.test.ts` 30/30（含 #1266 新用例），两轮回归、既定设计检查结果同上；`make release-check` 通过（之后的 #1272 只改文档）。
- 11-12 合入 #1275 后在 `dev` `2924de0` 重建 binary：`web.binary.test.ts` 31/31（含 #1275 新用例），两轮回归、既定设计检查结果同上；`make release-check` 通过。
- 11-12 合入 #1277、#1281、#1286 后在 `dev` `fa53b50` 重建 binary：`web.binary.test.ts` 31/31，两轮回归、既定设计检查结果同上；`make release-check` 通过。
- 11-12 第三轮子系统测试（启动退出、MCP、设置权限、ChatGPT 与记忆、claude web、Agent/Teams、Mods/hooks/skills 七个线程）的修复合入后，在 `dev` `e375765` 重建 binary：`web.binary.test.ts` 31/31，两轮回归、既定设计检查结果同上，`make release-check` 通过；#1329 与 #1331 合在一起的 Teams 相关单测（收件箱归属与轮询、汇报结束本轮、`task_updated` 的 `is_idle`、SDK 事件即时写出、网页团队面板）全部通过。
- 11-13 合入 #1337 后在 `dev` `8d13e5a` 重建 binary：`web.binary.test.ts` 31/31，两轮回归、既定设计检查结果同上；`make release-check` 通过。
- 11-13 合入 #1339 后在 `dev` `e3cdd6a` 重建 binary：`web.binary.test.ts` 31/31，两轮回归、既定设计检查结果同上（bypass 下无法解析的删除目标照常执行）；`make release-check` 通过（之后的 #1341 只改单测）。
- 11-13 合入 #1344 后在 `dev` `e504470` 重建 binary：`web.binary.test.ts` 31/31，两轮回归、既定设计检查结果同上；`make release-check` 通过。
- 11-13 合入 #1351 后在 `dev` `83de762` 重建 binary：`web.binary.test.ts` 31/31，两轮回归、既定设计检查结果同上；`make release-check` 通过。合入 #1353（只改网页）后在 `c69c633` 重建：`web.binary.test.ts` 31/31，`make release-check` 通过。
- PR CI：单测 5 片、lint 与 tsc、Linux 沙箱、官方对照、Linux/macOS/Windows e2e 与 web e2e；之后合入 `dev` 的代码 PR（至 #1353）都在 CI 全绿后由 `automerge` 合并，纯文档 PR（#1021、#1025、#1029、#1031、#1036、#1039 等）直接合并。

## 2026-10-30 - v2.1.296 - Agent 生命周期与 Teams 修复、内嵌 bfs/ugrep 搜索、coordinator 模式、/hooks /theme /config 对齐官方 2.1.311、权限模式转换修复、claude web 本地网页界面与项目模式

### 版本状态

- 发布候选：`dev` 合并到 `master` 后打 tag `v2.1.296`。本条目汇总 `v2.1.295` tag（master `e3fca04`）之后至 PR #784 的全部变更（PR #530 之后主要是 `claude web` 与它的项目模式）；`Makefile VERSION` 与 README 发布版本同步为 `2.1.296`，`package.json` 保持 `0.0.0-dev`。版本号与官方版本号无对应关系（本轮对照基线为官方 2.1.311）。

### 关联提交

- PR 合并提交（`git log --first-parent e3fca04..dev`）：#263、#272、#280 Teams 通知；#264、#269 agent 视图 pill（加入后又按用户要求撤回）；#268、#274、#276、#283、#284、#288、#303、#306 agent 生命周期；#290、#296、#302 coordinator 模式；#278、#289 SQLite 记忆检索；#293 Bash 折叠；#304、#316 权限与 Bedrock；#309、#311 REPL 对话框；#313 任务通知格式；#315、#319、#321 agent summary；#317、#331 Agent SDK；#323、#325、#329、#334、#346、#349 `/hooks`、`/theme`、`/agents`、`/memory`、`/config`；#327 内嵌搜索工具；#332 流式工具执行；#339 新 hook 事件；#342、#344、#347、#350 多轮对照修复；#354 权限模式转换与 Stop hook；#357 session memory；#359 权限提示与 footer 对齐官方；#363 模型默认值、会话标题与 `/ide`；#368 斜杠命令、`!` 命令回复与输出上限；#371、#374、#379 `--continue`/`--resume` 保留 prompt cache 与历史；#376 `/feedback`、`/output-style`、`/effort`、`/model` 与 SDK 字段；#383 `/hooks`、`/clear`、`/fast`、`/ide` 与对话框文案；#386 `/btw`、`/skills`、`/usage`、`/model`、`/status` 等命令对齐；#389 plan 模式权限、工具列表、会话标题与 agent 视图入口；#392 `/powerup`、agent 视图默认、编辑器上下文、插件市场筛选与内嵌 seccomp；#393 `/powerup` lint 修复；#395 rewind 链接安全、MCP transport、footer 与快捷键默认值；#398 内置技能、`/clear` 标题与 `/help` 提示；#401 会话费用计算；#403 Bash 权限 AST 解析；#404 `claude-api` lint 修复；#406 PR CI 运行 eslint；#410 Select 换行、plan 模式 accept-edits 选项与 `/resume` 选择器；#413 `/context`、按模型估算 token、`/doctor` 技能与界面细节；#416 SDK 初始化字段、headless 命令、`/verify`、Explore agent 与命令补全；#419 system prompt、hook、压缩、Agent 结果与 `-p --resume`；#422 工具提示词精简、SDK control request 与 `auth status`；#425 调度与 worktree 工具提示词精简；#428 Terminal、NotebookEdit、Task/TodoWrite 提示词与 Bash Git 规则；#430 Sonnet/Haiku 5.5 关闭 thinking 时改用 adaptive；#434 SDK 压缩与状态消息、`/cost`；#436 压缩保留最后一轮与 `/compact` 后恢复会话；#439 SDK result 与流字段、git 指引默认关闭；#442 SDK control response 字段；#445 headless 斜杠命令、工具错误提示与移除 attribution 设置；#448 工具输入修复、Bash 超时与文件类型检查；#451 ripgrep 报错、工具结果文案与 CLI 参数校验；#453 未信任工作区忽略项目 allow 规则与 additionalDirectories；#456 `mcp` 子命令、管道输出、stream-json 输入与 `--agent` 校验；#459 先读后写检查随读权限、工具结果说明、Glob/Grep 路径报错与 Bash 超时输出；#462 bypass 写项目外文件、Read 空文件与空行、agent 列表排序；#465 PreToolUse hook 拒绝提示、`continue:false` 与 SDK `permission_denials`；#470 `continue:false` 先执行调用、SDK `permission_denied` 事件与 `status` 发送条件；#468 ChatGPT 登录走代理、account id、Usage 标签与按账号的默认模型；#476 CLI 帮助排版、`--agents` 文件、`-p` 参数与空会话 `/context`；#477 `REPL.submit` 测试夹具更新；#480 `--autocompact`、`--forward-subagent-text`、`-p` fork 模式、`--brief` 与 `Bash(cmd *)` 建议；#483 `claude purge`、`respawn --all` 与 `--restricted`；#486 `--ax-screen-reader` 与后台会话命令用法文本；#489 `rm --force-remove-worktree` 与 agents 派发选项；#492 `/rename` 后输入框会话名、`-p` 设置加载报告与 rm 帮助；#495 auto-mode CLI 与 Haiku 主模型下的分类器模型；#498 mod 附件 token 计数、`/compact` mod 输出、fork 提示词与过期单测；#501 CI 运行全部单测；#509 单测前刷新 Git 索引；#504 远端任务控制（`send_task_message`、ssh/Direct Connect `/tasks`）与 `cc://` 权限模式；#513 单测 CI 负载竞态；#514 `claude web` 设计文档与交互原型；#517、#519、#521、#527、#530 单测 CI 负载竞态；#523 headless 会话向客户端转发 mod 的 `ui_prompt_*`、`ui_copy` 与 `ui_read_selection` 请求；#530 另把 master 上仅含合并提交的历史（#251、#260）并回 dev，不改动文件；#535 把 master 的 v2.1.296 发布合并提交并回 dev，不改动文件；#536 合入 `claude web` 集成分支 `claude-web`（#524 M0 子命令与本地服务安全、#525 M1 渲染、审批、模式与模型、#528 M2 会话管理、#531 M3 文件上传与预览、#533 M4a Agents 面板、#534 M4b/M5 team、刷新恢复、来源、导出、`/` 面板、局域网与 TLS、网页预览、手机布局与功能文档）；#537 按批准的原型重建界面；#538、#539、#540 原型补账号卡片、认证子菜单、API key 弹窗与统计；#541 Terminals、Monitor 与 Background Tasks 页签；#542 账号卡片、认证子菜单、API key 弹窗、设置与用量；#543 侧栏 MCP、Channels、Skills、插件、记忆、Hooks、Mods 与统计弹窗；#544 对话区 diff、审批结果、上下文弹层、待办与 `@` 补全；#545 项目视图原型与设计文档；#547 ModsPane.focusOwner 单测竞态；#548 项目与协调者会话（项目模式 P2）；#549 侧栏分段、悬停卡片与右键菜单（P1）；#550 任务面板、任务持久化与恢复（P3）；#551 交互检查修复与三平台 web e2e（P4）；#552 新会话上传预览 500、未捕获错误的纯 JSON 500、待办置顶的下一项与按 `claude auth status` 判断登录；#553 `claude web` 文档与截图；#554 项目页停止任务的错误、迟到的停止通知与移入项目的会话；#556 项目生命周期与界面修复；#557 任务进度清单、子代理首轮 deferred tools 与 workflow 记录原子写入；#562 deferred tools 缓存与 headless MCP `tools/list_changed`；#563、#566 `claude web` 复测修复；#564 coordinator 模式 CLI 修复；#568 长回复跟随滚动；#570 首次启动安装 Esonhugh-Marketplace；#572 思考强度菜单、任务默认思考强度与 Daybreak；#574 压缩后的历史与阅读位置；#577、#587 压缩保留滚动区与 `/compact` 期间排队的提示；#578、#580 回合中途发送消息与停止时放回输入框；#583 Usage/Status 数据与折叠；#584 每轮一个标题；#589 界面修复与后台子代理的 Terminal 工具；#590 网关上报的上下文窗口；#592 步骤折叠与紧凑任务卡片；#594 预览里切换文件；#596 Status 完整 session id；#598 文件改动不折叠；#601 worker 交回报告；#602 统一输入框；#604 全屏首行；#607 team 汇报不作标题；#610 所有输入框接受拖放；#611 回复操作行；#615 PDF 连续滚动；#617 未登录禁用 Agents 输入框；#618、#627、#630、#636 SQLite 记忆检索（两字中文、简繁、长提示、变音符号）；#622 `@` 任务与 agent；#623 与 CLI 共用 `↑` 历史；#624、#626、#640、#653、#699、#701、#706 Workflow 页签；#633 跟随系统主题、侧栏入口合并、Channel 消息与长会话性能；#634、#638、#644、#649、#665、#675 Agents 面板与给 agent 发消息；#641、#650 rewind、排队提示与拒绝权限后的用时行；#642 长会话打开在底部；#646 `@` Codex 应用；#655 开发频道；#656 Status 的 Base URL 行与 `/compact` 按钮；#658、#660 自动压缩中 Esc 与压缩单测；#666、#687 记忆自动召回；#667 Rewind 与文件检查点；#668 独立二进制不再报安装方式警告；#672 `/effort` 滑块；#677 lint 修复；#678 按需显示的右侧页签；#680 ChatGPT 额度；#681 Terminals 抽屉；#683 Bun 版本检查；#685、#689、#691、#693、#697 对话中的事件行；#695 修复 dev CI 与立即发送排队消息；#703 headless 拒绝待批准的跨会话消息；#708 worker 之间的 SendMessage；#711 统计里的 Codex 活动；#712、#714、#716 预览评论；#718、#720、#723 消息地址与同目录会话；#726 预览“显示全部”；#727 项目模型菜单的 Daybreak 与继承的思考强度；#728 一次 @ 多个任务或 agent；#730 侧栏项目徽标；#733 MCP 失败原因；#734 项目设置菜单不被裁切；#735 文档与截图导览；#737 任务框 `/` 菜单回退；#740 频道审计；#741、#742、#743 web 复验修复；#745、#746、#748 协调者“交给”行的任务 @ 标签；#750 发版前扫描修复（lint 与 tsc、`claude doctor`、`--bg` 信任检查；lint CI 增加 tsc）；#752 网页认证菜单切换已保存的登录与 key；#754 macOS 沙箱信任系统根证书、`channel_enable` 被拒时停止已启动的频道服务器、开启频道期间不按空闲停止网页会话、频道只受 `channelsEnabled: false` 限制；#756 频道失败原因、停止后无残留服务器与运行中安装后开启；#759 长路径、页签、菜单与标题不溢出窗口；#761 project 移入 e2e 刷新前等待会话标题；#762 Wiki 截图重拍；#763 本条目补到 #762，修复给 agent 连发两条消息时后一条短暂显示在前，并修复沙箱自动放行被 AST 解析拦下；#768 Mod 下拉框可点击选项，`claude agents` 矮终端不再重复绘制会话行；#771 复合命令里每个输出重定向都检查权限，Wiki 文案修正；#776 云端容器里 fast mode 按注入的 OAuth token 查询组织状态；#779 依赖安全升级（shell-quote 1.9.0、protobufjs 7.6.6）；#782 bash 模式 Tab 补全；#784 网页重载后会话标题与“Session not found”、dockTail 单测。
- 对应 issue：#16、#71、#72、#73、#74、#75、#76、#88、#141、#158、#261、#262、#265、#266、#267、#270、#271、#273、#275、#277、#279、#281、#282、#285、#286、#287、#291、#292、#294、#295、#297、#298、#299、#300、#301、#305、#307、#308、#310、#314、#318、#320、#326、#328、#330、#333、#335、#336、#337、#338、#340、#341、#343、#345、#348、#351、#352、#353、#355、#356、#361、#362、#365、#366、#370、#373、#375、#378、#382、#384、#388、#391、#394、#397、#399、#400、#402、#405、#408、#412、#415、#418、#421、#424、#427、#429、#433、#435、#438、#441、#444、#447、#450、#455、#458、#461、#464、#467、#469、#471、#473、#474、#475、#479、#482、#485、#488、#491、#494、#497、#500、#502、#503、#506、#508、#511、#512、#516、#518、#520、#522、#526、#529、#546、#555、#558、#559、#560、#561、#565、#567、#569、#571、#573、#575、#576、#579、#581、#582、#585、#586、#588、#591、#593、#595、#597、#599、#600、#603、#605、#606、#608、#609、#612、#613、#614、#616、#619、#620、#621、#625、#628、#629、#631、#632、#635、#637、#639、#643、#645、#647、#648、#651、#652、#654、#657、#659、#661、#662、#663、#664、#669、#670、#671、#673、#674、#676、#679、#682、#684、#686、#688、#690、#692、#694、#696、#698、#700、#702、#704、#705、#707、#709、#710、#713、#715、#717、#719、#721、#722、#724、#725、#729、#731、#732、#736、#738、#739、#744、#747、#749、#751、#753、#755、#757、#758、#760、#764、#765、#767、#769、#770、#772、#774、#775、#780、#781、#783。

### 变更内容

#### 需要用户处理的行为变化

- `make build` 与 `bun package:binary` 在 Bun 低于 `package.json` 的 `packageManager`（1.4.2）时拒绝打包：Bun 1.3.x 打出的二进制加载内置 agents-md Mod 时报 `validateModule` 错误（#682）。
- `memory.extraction` 默认改为 `off`，退出时不再等待“Saving memories…”；需要时设为 `sessionEnd` 或 `everyTurns`（#305）。
- session memory（为当前会话维护 `session-memory/summary.md`）默认关闭，与官方一致，开启 auto memory 也不会运行；13 轮真实对话中省去 23 至 29 次额外的 `Edit` 调用（#356）。auto memory（`autoMemoryEnabled`，默认开）现在只负责加载与检索长期记忆，后台补记由 `memory.extraction` 单独控制，默认 `off`。
- Linux 与 macOS binary 内嵌 bfs 4.1.1 与 ugrep 7.8.4，Glob/Grep 工具改由 Bash 中的 `find`/`grep` 完成，与官方一致；`--tools` 或 `--allowedTools` 点名 Glob 或 Grep 时保留这两个工具；Windows 不变（#326、#141）。
- `/agents` 交互向导移除，输入 `/agents` 显示官方的提示，改为手写 `.claude/agents/*.md`（#328）。
- coordinator 模式进入默认构建，只在 `CLAUDE_CODE_COORDINATOR_MODE` 加上 `-p`/SDK 或 `CLAUDE_CODE_REMOTE` 时开启，本地交互会话不会进入（#285）。
- 主循环始终使用流式工具执行（#330）。
- transcript 保存 attachment，与官方一致；`--continue`/`--resume` 后不再重复公布列表，system 与消息的 prompt cache 不再失效（#370）。git status 从 system prompt 移到 `session_context` attachment，每个会话只公布一次（压缩后再公布），改过文件的会话恢复后不再整段重写 cache（#373）。rewind 选 Summarize from here（partial compact）后恢复会话不再丢失保留段的历史（#378）。完整压缩与官方 2.1.311 一致，总结除最后一个 API 轮次外的全部内容，最后一轮原样保留（边界带 `preserved_segment`）；以本地命令输出结尾的会话恢复时不再被当作中断的 prompt，也不再补 “No response requested.”（#435）。
- `/output-style` 恢复为可用命令：列出 default、Proactive、Concise、Explanatory 与 Learning，`/output-style <name>` 写入本地设置；Proactive 与 Concise 使用官方提示词与每轮提醒（#366）。
- 移除 `TeamCreate` 与 `TeamDelete` 工具，新增 `ReportFindings` 工具，与官方 2.1.311 一致；Bash 提示的 `ctrl+e` 解释功能移除（#388）。
- 快捷键默认值对齐官方：Chat 中 `ctrl+l` 为 `chat:clearInput`、`cmd+k` 为 `chat:clearScreen`（均重绘并保留输入）；确认对话框不再响应 `y`/`n`；新增 Task `ctrl+x ctrl+b` 与 DiffDialog `j`/`k`（#394）。
- 内置 `claude-api` 技能改为官方 2.1.311 内容并默认启用（`CLAUDE_CODE_DISABLE_CLAUDE_API_SKILL` 关闭），`managed-agents-secure` 子命令带官方的 PreToolUse 守卫；新增内置技能 `fewer-permission-prompts`、`run`、`run-skill-generator`；Skill 工具列表包含 `init`、`security-review` 等内置提示命令（#397、#399）。
- 会话费用按官方 2.1.311 计算：1 小时 cache 写入按 2 倍输入价，`claude-sonnet-5-5` cache 读取为 $0.10/Mtok，`inference_geo` 为 `us` 时 token 费用乘 1.1，Opus 4.6/4.7 fast 为 $30/$150（#400）。
- Teams 不再处理收件箱中的 `mode_set_request` 与 `team_permission_update`，与官方一致（#74）。
- 子代理嵌套深度保持 5 层（官方为 3 层，按用户决定不改）。
- 模型默认值对齐官方：first party 下 `haiku` 别名指向 `claude-haiku-5-5`（第三方提供商仍为 4.5），Haiku 5.5 使用 adaptive thinking、effort 与 1M 上下文和对应定价；Sonnet 5.5 默认 effort 为 medium；自定义 `ANTHROPIC_BASE_URL` 且无 Console key 时，辅助请求使用主循环模型（#361）。
- `claude-sonnet-5-5` 与 `claude-haiku-5-5` 上关闭 thinking 的请求（主循环、子代理、辅助请求与 API key 检查）改为发送 `adaptive`，不再发送 `between_tools`，与官方 2.1.311 一致；修复 Haiku 5.5 子代理返回 400 `thinking.type.between_tools is not supported` 的问题（#429）。
- 移除 `/vim` 与 `/pr-comments`，与官方一致（vim 模式仍在 `/config` 中切换）；`!` 命令执行后 Claude 默认会回复，可设 `respondToBashCommands: false` 关闭；Opus 5.5 与 Sonnet 5.5 默认最大输出 token 改为 128k，其余模型按官方目录取值（#366）。
- 内置的 commit/PR 工作流指引、Bash 描述中的 `# Git` 段落与 git status 默认不再放入 system prompt（与官方默认开启不同，按用户决定）；设 `includeGitInstructions: true` 或 `CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS=0` 开启（#438）。
- headless 与 SDK 会话在未信任的工作区中忽略项目 `.claude/settings.json`（cwd 为 home 时的用户设置除外）与 git 跟踪的 `.claude/settings.local.json` 里的 `permissions.allow` 和 `permissions.additionalDirectories`，并在 stderr 各提示一次，与官方 2.1.311 一致；deny 与 ask 规则照常生效。交互式会话由信任对话框列出这些条目，接受信任后不再像以前那样整个会话丢弃 git 跟踪的 local 规则（#450）。
- 使用 ChatGPT 登录 OpenAI 时，默认模型（以及 `opus` 别名）改为账号 `/codex/models` 列表中按 `priority` 排在最前的模型，隐藏模型排在最后；没有可用缓存、API key 或网关列表时仍回退到 `gpt-5.6-sol`（#473）。
- `-p` 与 SDK 会话默认开启 fork 模式（与官方 2.1.311 一致）：headless 下由子代理再启动的子代理在前台运行；`-p` 中的 agent 仍默认后台运行并保留 `run_in_background`（#479）。
- 移除 `attribution` 与 `includeCoAuthoredBy` 设置，不再提供 Co-Authored-By 入口（按用户决定）；远程会话链接保留（#444）。
- `-p`/SDK 中的斜杠命令对齐官方 2.1.311：仅交互可用的内置命令提示不可用，未知命令交给模型并附说明，本地命令错误作为 result 文本，`/compact` 拒绝模型从未回复的会话，`/config` 列出可用键，`/fast` 只在本会话开启，`/model` 不再写入 settings.json；斜杠命令的 UserPromptSubmit 使用新的 `prompt_id`；缺失的内置工具说明原因（已禁用、此处不可用或改用 Bash 的 `find`/`grep`），未知技能提示最接近的命令（#444）。
- `/doctor`（别名 `/checkup`）改为官方 2.1.311 的体检技能，检查配置并提出修复，`/doctor prompt-audit` 转交 `claude-api` 的提示词审计；`claude doctor` CLI 仍打开原诊断界面（#412）。
- token 估算按模型取值：Claude 5 等新 tokenizer 模型按 3 字节/token，旧模型仍为 4，影响 `/context`、自动压缩与阻塞阈值以及技能列表预算；技能列表预算为上下文窗口 × 字节/token × `skillListingBudgetFraction`（默认 0.01），单个描述上限为 `skillListingMaxDescChars`（默认 1536，原为 250 字符）（#412）。
- Explore agent 使用官方提示词，模型改为 `inherit`（父模型高于 Opus 时上限为 `opus`，`CLAUDE_CODE_DISABLE_EXPLORE_INHERIT_CAP` 关闭上限），与官方一致；原先外部用户使用 haiku，费用会随主模型上升（#415）。
- `/verify` 改为官方技能并对所有用户开放（#415）。
- system prompt 的会话指引、`# Memory` 段落与新增的 `# Context management` 段落对齐官方 2.1.311，移除 `summarize_tool_results` 段落；Write/Edit 结果附上“file state is current in your context”说明；压缩回复缺少 `<summary>` 块时再请求一次；`claude -p --resume <id>` 不带 prompt 时报错退出（原先卡住），`--resume` 接受完整会话标题（#418）。
- 工具与 harness 提示词精简并修正：Bash 描述从 2519 字符缩短，Monitor 描述去掉大部分示例，Read 改为只读需要的部分，agent 列表只在独立任务时建议并行启动，lean 提示说明提醒通过 `<system-reminder>` 送达（#421）。`ScheduleWakeup`、`EnterWorktree`、`ExitWorktree` 与 `CronCreate` 的描述改为紧凑条目、保留全部规则，Monitor 恢复 CI 轮询示例；Task 工具与 TodoWrite 描述每行一条规则（TodoWrite 由 9.1K 缩到 1.2K 字符），NotebookEdit 改为描述 `cell_id`，Terminal 写明全部 action 与 capture-pane 模式；Bash 描述增加简短的 `# Git` 段落（仅在要求时 commit/push、默认分支上先建分支、不用 `-i`、GitHub 操作用 `gh`），受 `includeGitInstructions` 与 `CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS` 控制；首个请求的 system 与工具定义约 45.6K 字符（官方 2.1.311 约 64.6K）（#424、#427）。
- Terminal 的 `kill-pane` 与 TaskStop 不再给模型排队任务通知，只发 SDK `stopped` 事件，与 Bash 任务一致（#427）。
- 会话能通过 Bash 或 PowerShell 读文件时，Write/Edit 不再要求先 Read；Bash 超时的 `sleep` 直接结束而不转后台，被结束的命令报告 “Command timed out”，因超时转入后台的命令会说明；Edit、Write 与 NotebookEdit 拒绝非 UTF-8 文本文件，Write 写入目录或设备时说明原因，无法读取头部的图片被拒绝；Read、Edit、Write 与 Bash 的常见错误输入在校验前自动修正；嵌入的 bfs/ugrep 路径不可读时忽略，不再把 `/$bunfs` 路径泄漏给子进程的环境变量（#447）。
- Grep 与 Glob 遇到 ripgrep 拒绝的正则、文件类型或 glob 时报告错误，不再显示 “no matches”，Grep 也接受 `file_path` 与 `-l`/`-c`/`-r` 写法；WebFetch 说明无点主机名，SendMessage 的不可达提示、Monitor 拒绝空命令、CronCreate 的 “Every minute” 与下次运行时间与官方一致；`--max-turns`、`--agents`、`--json-schema`、`--max-budget-usd` 的非法值立即报错，`--settings` 找不到文件时显示解析后的路径（#450）。
- `claude mcp list`/`mcp get` 显示连接失败原因，`url` 无效时给出提示，删除命令与未找到提示的文案与官方一致，`mcp reset-project-choices` 现在也清除 `settings.local.json` 中的批准；非 TTY 输出不再带同步更新控制序列，未变化的帧不再重复写出；stream-json 输入的坏行与缺少 role 的报错按类型和长度说明；未知的 `--agent` 直接报错，deny/ask 规则写了不存在的工具时给出警告，帮助与安装文案对齐官方（#455）。
- 先读后写检查在所有权限模式下都跟随读权限：Read 有 deny/ask 规则时仍要求先读，路径级 ask 只在 bypass 下视为可读（Bash 仍算可读）；Edit 未读文件时不再声称文件已在上下文中，恢复过期读取时附上官方说明；Write 与 Grep 的输入被自动修正时在结果中说明；Glob/Grep 路径不存在或不是目录时以普通错误文本返回；因超时转入后台的 Bash 命令保留已有输出并提示可用 TaskStop 停止（#458）。
- bypass 模式下写入工作目录外未读过的文件不再被误要求先读；Read 读空文件时提示文件为空而不是偏移越界，读到空行时照常显示带行号的空行；Agent 找不到子代理类型时按名称排序列出可用类型（#461）。
- PreToolUse hook 拒绝调用时，模型只通过工具结果看到拒绝原因，不再额外收到重复的 hook 错误提示；PreToolUse hook 返回 `continue:false` 时先执行该调用再结束本轮（以前加载 Mods 时会拒绝该调用）；SDK result 的 `permission_denials` 也列出被 hook 拒绝的调用（#464、#469）。
- OpenAI 的 token 交换、刷新与 device code 请求不再单独设置代理，改由全局代理 agent 处理并遵守 `NO_PROXY`，修复在 CONNECT 代理后登录返回 403（#467）；登录与刷新时从 id_token 保存 ChatGPT `account_id`，并在 Responses、用量、模型列表、Codex Apps 与 ssh 代理请求中发送 `chatgpt-account-id`；Usage 页的账号行改为 `OpenAI Account`，与 Status 页一致（#471）。
- `--help` 采用官方 2.1.311 的排版（选项列宽上限 36、描述按宽度换行），隐藏 `--await-initialize`、`--channels`、`--dangerously-load-development-channels`、`--messaging-socket-path` 与 `--mcp-debug`（仍可使用）；`-p` 下 `--agents` 的值不是 JSON 对象时按文件读取；新增 `--prompt-suggestions`；`--fallback-model` 与 `--model` 相同时不再报错；空会话的 `/context` 不再计入消息 token（#475）。
- 新增 `--autocompact <auto|tokens>` 覆盖本会话的自动压缩窗口；新增 `--forward-subagent-text`（也可用 `CLAUDE_CODE_FORWARD_SUBAGENT_TEXT` 或 SDK initialize 的 `forwardSubagentText`）转发前台子代理文本与嵌套子代理消息；默认构建包含 brief 模式，`--brief` 开启 SendUserMessage 与对话布局；Bash/PowerShell 前缀规则建议、帮助与示例改用 `cmd *` 写法；`-p` 结果新增 `queued_turn_count`，`--resume` 帮助注明可按名称恢复，`--model` 帮助列出 `fable`（#479）。
- 新增 `claude purge [path]`（`--dry-run`、`-y`、`-i`、`--all`，输出与官方 2.1.311 一致），同时删除该项目在 SQLite 记忆检索索引中的记录；`claude respawn --all` 按从新到旧重启所有运行中的后台会话；新增 `--restricted`（或 `CLAUDE_CODE_RESTRICTED=1`）：除非 `--tools` 指定，否则移除执行代码的工具与 WebFetch，忽略用户、项目与 local 设置，拒绝 bypassPermissions，关闭自动记忆与 UDS 消息，改用 Glob/Grep，文件工具限制在工作目录内，设置与 `.git` 写入仍需人工批准（#482）。
- 新增读屏模式：`--ax-screen-reader`、`CLAUDE_AX_SCREEN_READER` 或用户/managed/`--settings` 中的 `axScreenReader`（项目与 local 设置不能开启）；Ink 输出改为纯文本，不画边框、颜色与内边距，不进入全屏，行格式（`you:`/`claude:` 前缀、`warning:`/`effort:` 标签、提示符位置等）与官方 2.1.311 一致；`stop`/`kill`、`attach`、`logs`、`respawn` 的 `--help`、缺少 id 与未知选项输出官方的 `Usage:` 文本，`claude --help` 中 attach、stop、rm 的说明对齐官方（#485）。
- `claude rm` 无法移除会话 worktree 时保留会话并报告 `remove_failed`，给出官方后续步骤；`--force-remove-worktree <id>` 删除目录并保留分支（tracked 文件有未提交改动或 git 已不认该 worktree 时不提供）；agent 视图连按 ctrl+x 走同一路径；rm 参数解析、错误文本与用法行对齐 2.1.311。`claude agents` 支持官方派发选项（model、effort、permission mode、`--agent` 等），并传给 agent 视图派发的每个会话，header/footer 显示对应值（#488）。
- `/rename` 后输入框立即显示新会话名（此前不刷新）；`--name` 启动即显示会话名。`-p` 文本模式下，未加载的设置文件和被跳过的条目按 2.1.311 的文本输出到 stderr，JSON 输出模式不输出；`-p`、`--name` 帮助文本对齐官方。`claude rm` 帮助恢复为 `rm <id>`，缺少 id 时打印用法并以 1 退出（#491）。
- `claude auto-mode`：`config` 展开 `"$defaults"`，输出与 2.1.311 一致；`defaults` 支持 `--label <prefix>`；`critique` 不再把只有 `$defaults` 的列表当作自定义规则，含 `$defaults` 的部分标为与默认规则并存；`reset` 列出被移除的键，并给出 `claude auto-mode config` 提示和 flag/managed 说明。主模型为 Haiku 时，auto mode 分类器与官方一样改用 Sonnet 5（#494）。
- 阻塞上限的 token 估算改为统计实际发送的附件，mod 的 `prompt.attachment` 投影也计入；mod `command.run` hook 在 `/compact` 时恢复 `resultText`（SDK `result` 仍与 2.1.311 一样为空）；fork 模式提示词改用官方文本（`subagent_type: "fork"` 才创建 fork，其他取值启动无上下文的新 agent）；同步更新多处行为已变而断言过期的单测（#497）。
- CI 新增 `unit-tests` 工作流，PR 上逐文件运行全部 `src/**/*.test.ts(x)` 单测（bwrap 相关测试仍在 `linux-sandbox-tests`），并修正一批依赖环境或已过期的单测（#500）；运行前先刷新 Git 索引（#508）；修稳两个在 CI 并发负载下偶发失败的测试（#512）。
- 远端任务控制：SDK 新增 fork 专用 control request `send_task_message {task_id, text}`（运行中 subagent 排队、已结束 subagent 恢复、运行中 teammate 注入）；`get_task_output` 支持 Terminal 工具的 `interactive_terminal` task。`claude ssh` 与 Direct Connect（`cc://`）下 `/tasks` 打开远端任务对话框，可查看任务、输出，给 agent/teammate 发消息，按 `x` 停止；Direct Connect 也跟踪远端任务数（#503）。交互式 `cc://` 现在把 `--permission-mode` 一并转发到远端，修复本地显示 bypass 而远端仍按默认模式拒绝工具的问题（#506）。新增 `claude web` 设计文档（仅文档，#502）。
- SDK 新增 `system/permission_denied` 事件，在调用未经询问就被拒绝时发送（`-p` 下无人应答的 ask 或规则 deny，stdio 下询问宿主前的 deny；hook 决定不报告）；`system/status` 的 `requesting` 只在 `--include-partial-messages` 时发送（#469）。
- 同时存在 API key 与 OAuth token 时，`claude auth status` 报告 API key（与实际请求一致），并补上 `analyticsDisabled`、`projectsDirectory` 与 `configDirectory`；`mcp get`/`mcp login` 找不到服务器时列出已配置的服务器或提示 `claude mcp add`（#421）。
- `claude --bg` 在从未接受过信任提示的目录中直接报错退出（`Workspace not trusted…`，与官方 2.1.311 一致），不再启动一个停在首次启动与信任界面、永远不会执行任务的后台会话；`claude doctor` 在没有终端可读按键时（stdin 不是 TTY，如 `CI=true` 或管道）提示改在终端或会话中运行 `/doctor` 并以 1 退出，不再挂起（#749）。
- 频道插件的 MCP 服务器只在开启了该频道的会话中启动（`reload_plugins` 也不再启动未开启或已禁用的频道服务器），审批可经频道转发给 headless 会话（#739、#738）；headless 会话被中断时返回 interrupted 结果而不是报错结束（#738）。
- 频道（Channels）默认可用：只有托管设置显式写 `channelsEnabled: false` 时才关闭；官方在 Team/Enterprise 套餐与未设置该项的托管安装上也会关闭，本 fork 不再这样做（按用户决定，#754）。`channel_enable` 在策略拒绝时停止它刚启动的频道服务器并恢复为已禁用（#758）。
- macOS 沙箱里的命令信任系统钥匙串的根证书：首次需要时用 `security find-certificate` 导出到 `$CLAUDE_TMPDIR/macos-trust-bundle.pem`，沙箱命令带上 `CURL_CA_BUNDLE` 与 `SSL_CERT_FILE`（用户已设置时不覆盖）；此前 `/etc/ssl/cert.pem` 缺少新根证书、Seatbelt 又挡住钥匙串校验服务，`curl https://example.com` 等站点证书校验失败（#753）。

#### Agent 与 Teams

- leader 重新收到 teammate 的 idle 通知；idle 通知带上回复结果（最多 4000 字符），每批最多 16000 字符；被 TaskStop 的 agent 报告 killed 而不是 failed（#262、#270、#271、#279）。
- 退出时同步结束后台 agent 的 shell 进程组，终端关闭时也会执行清理与 SessionEnd hook；恢复的 agent 保留最后一轮历史并使用自己的嵌套深度；TaskStop 可按名字或 `name@team` 停止 teammate（#265、#266、#267）。
- 后台子代理自己的后台 Bash/Monitor 在其回合结束后继续运行，等待期间发送“is waiting on its own background work”提示（#273、#275）。
- 通知行显示用时，回合行显示 `done <时间>` 与 `Waiting for N background agents`；Bash/PowerShell 只拒绝 25 秒及以上的开头 `sleep`；agent 通知在回合中途送达，SendMessage 恢复时返回 `Resuming agent <名字>`（#282、#287）。
- 达到回合上限的 worker 报告“stopped at its N-turn limit”并带部分结果，worker 回合上限改为 500（#281）。
- 有名字的 Agent 加入隐式的 `session-<id>` team；`/exit` 有后台工作时弹出确认；闲置 teammate 30 秒后从面板隐藏；SendMessage 接受 `name@team`；`--continue` 后可按 id 恢复 teammate；被结束的 agent 的工具调用补上结果（#294、#295、#298、#299、#300、#301、#305）。
- coordinator 保留 Skill（只读加载）、ListAgents 与 Workflow，`CLAUDE_CODE_BRIEF` 与 `CLAUDE_CODE_COORDINATOR_EXTRA_TOOLS` 生效（#291、#297）。
- 新设置 `agentSummary`（`full`/`short`/`off`，`/config` 中为 “Background agent summaries”）；summary 请求改为 `maxTurns: 1` 且不写 cache；agent 面板行显示 summary（#314、#318、#320）。
- 任务通知使用官方格式（system-reminder 与 SYSTEM NOTIFICATION 标题，带 `subagent_tokens`）；teammate 发给 leader 的消息使用 peer 包装；workflow agent 以 `workflow-subagent` 运行并保留 ListAgents 与 Cron 工具；teammate 的其他 agent 提醒只注入一次（#336、#337、#341）。

- `-p`/SDK 每轮的 result 立即发出，不再等后台 worker 结束，文本 `-p` 打印每一轮的结果；关闭时被停止的 worker 不再触发新的模型回合；REPL 空闲且输入框为空时 ctrl+c 先停止后台 agent，再连按退出；`--continue`/`--resume` 把上个进程退出时仍在运行的 worker 报告为已停止的任务通知，协调者不再一直等它；TaskStop 通知写明 “was stopped by Claude” 或 “was stopped by user”，SendMessage 恢复结果带 `resumedAgentId`；footer 不再重复面板里已列出的 agent 数，与官方一致（#560）。
- 新建的子代理在第一个请求里就公布 deferred tools，第一轮即可加载 WebFetch 等（#558）；后台子代理也有 Terminal 工具，退出时关闭自己开的终端（#588）；workflow 运行记录先写临时文件再重命名，其他进程不会读到半个文件。
- 发给运行中 subagent 的消息（在 agent 视图里输入或 SendMessage）写进它的 transcript，查看和从 transcript 恢复时不再丢失（#599）；用户在 agent 里输入的消息以用户身份送达而不是协调者，恢复 agent 时不再重复追加整段 sidechain transcript，父会话在下一次任务通知里看到这些消息（#673）；给正在从 transcript 恢复的 agent 再发消息时排在这次恢复之后，不再并行恢复而分叉 transcript（#694）。
- subagent 之间的 SendMessage 包成 `<agent-message from=…>` 并标为 peer 来源，收件方可以回复发送方，与官方 2.1.317 一致（#707）。
- 非交互会话（`-p`、`claude web`、SDK）收到需要批准的跨会话消息时立即回复 refused，不再挂到过期，发送方的提示写明原因；`-p` 在 transcript 里记录 cron 的 “Running scheduled task” 行（#110、#702、#703）。

#### 权限

- plan 模式（auto 可用时）下 cwd 内的写文件不再被直接放行；Bash/PowerShell 提示的 “Yes, and always allow access to …” 只添加规则与目录，不再把会话切到 acceptEdits（#351、#352）。
- `sh -c` 中命中 deny 规则时询问；`env`/`command` 等包装的读取命令按读取处理；危险删除的包装命令增加 `exec`、`setsid`、`ionice`、`busybox`、`doas`、`pkexec`；相对路径 deny 规则同时匹配符号链接；plan 审批经过模式转换检查；Terminal 中用控制键编辑过的行需要询问（#71、#72、#73、#74、#75、#76）。
- 权限提示文案对齐官方：Write 第 2 项写明将要应用的更新（如 “Yes, and switch to accept edits … for this session (shift+tab)”），ExitPlanMode 第 1 项为 “Yes, and switch to default (ask each time) for this session”，bypass 警告框不显示编号；Bash 提示在 default/acceptEdits 模式且 auto 可用时增加 “Yes, and switch to auto mode” 选项与 Tip，命令显示在虚线之间（#355）。
- plan 模式即使在 auto 可用时也询问用户，不再交给分类器；以 bypass 启动的会话进入 plan 模式时提示其不会询问；Bash 提示的标签显示完整路径（#388）。只有从 default 进入 plan 模式时，Write 提示才提供切换到 accept edits 的选项（#408）。
- rewind 不再通过符号链接、硬链接或非普通文件写入或删除被跟踪路径，恢复时以 `O_NOFOLLOW` 打开目标，被拒绝的路径记在 `skippedLinks` 并由 `rewind_files` 返回（#394）。
- release 构建启用 `TREE_SITTER_BASH`，Bash 权限检查改用 AST 解析，与官方一致：if/循环/`||` 分支中可能被改的变量视为未知，`read`、`printf -v`、`mapfile` 等的目标变量视为未知；命令读取自己设置的变量时询问（精确命令规则与沙箱自动放行除外）；引号内的 `"$HOME"` 按真实 home 目录做路径检查；`command`、`builtin` 作为包装命令剥离（#402）。
- 开启沙箱自动放行时，含环境变量（`$HOME`、`"$TOKEN"`、`${VAR}`）、`$(…)`、反引号、未加引号的 heredoc、`{a,b}`、`<(…)` 或 `$'…'` 的命令在沙箱内直接运行，与官方 2.1.311 一致；嵌套命令仍受 deny/ask 规则约束；命令名本身是变量、读取命令自己设置的未知值（循环变量、`$(…)` 结果）、函数、case 与 eval 仍询问（#765）。
- Mod 面板的下拉框可以直接点击选项，选完后再点一次会重新展开；此前 `/diff` 面板 `source:` 列表里点 T1/T2 没有反应，只能用 ↑/↓ + Enter（#767）。
- `claude agents` 在矮终端里不再重复绘制会话行：界面高度限定在终端内，列表只显示放得下的行并跟随选中行滚动；此前打开回复框后界面比终端高一行，关闭后残留重复的行（#772）。
- 默认模式下，含两个及以上输出重定向的复合命令（如 `echo ok > notes.txt && echo ok > /opt/x/out.txt`）会先询问，不再直接写到项目外；询问里给出的是项目外的路径，任一目标命中 deny 规则即拒绝（#769）。
- 云端容器（CCR）里 `/fast` 会用注入的 OAuth token 查询组织的 fast mode 状态，显示真实原因（如未开启 extra usage），不再一律显示“disabled by your organization”；OpenAI 路径不变（#775）。
- bash 模式（`!`）下按 Tab 会补全命令、变量和路径；此前没有建议时 Tab 根本走不到补全，`~/` 前缀补全后保持 `~/` 写法（#780）。
- 网页在新会话刚回复后立即刷新，侧栏不再一直按 id 显示该会话，重新打开时也不再停在“Session not found”：运行中的会话会稍后重读标题和对话记录（#781）。
- 依赖安全升级：shell-quote 升到 1.9.0，修复每条 Bash 命令都会经过的 `parse()` 平方级耗时（GHSA-395f-4hp3-45gv）和 CVE-2026-9277；protobufjs（OpenTelemetry 导出器依赖）升到 7.6.6，修复 CVE-2026-41242 等 12 条公告。含管道的命令和 `CLAUDE_CODE_SHELL_PREFIX` 里的 `~` 仍按原样展开（#774）。
- Bedrock/Vertex 凭证错误最多刷新 2 次，无凭证的 `claude -p` 约 4 秒失败（原约 3 分钟）（#16）。

#### Hooks

- 新增 `PostToolBatch` 与 `UserPromptExpansion` 事件（#338）。
- `effort` 只出现在带工具上下文的 hook 事件中，UserPromptSubmit 输入带 `session_title`；`--continue` 时 SessionStart 输入带 `seconds_since_last_response`、`context_tokens`、`prompt_cache_likely_expired` 与 `estimated_cache_write_usd`（#366）。
- `-p`/SDK 中也触发 `MessageDisplay`；斜杠命令回合的 hook 输入带 `prompt_id`；Write 的 `tool_response` 带 `userModified`；Agent 结果带 `canContinueAgent`（#418）。
- hook 输入补齐 `prompt_id`、PostToolUse `duration_ms`、TeammateIdle `agent_id`/`agent_type`、SendMessage `recipient_kind`；Stop 与 SubagentStop 输入带 `background_tasks` 与 `session_crons`（#335、#341、#353）。

#### 记忆

- SQLite 记忆模式下 SearchMemory 成为默认检索方式；中文提示也能召回，首个请求前即带上召回结果（#277、#286）。
- SQLite 记忆检索：两字中文词计入检索与召回，片段取命中词附近的文字（#605）；简体与繁体互相匹配（内置 OpenCC 字表，索引 schema 2 重建旧索引）（#620）；单次查询最多 200 个词，修复约 2000 字的中文提示让召回静默为空、SearchMemory 报错，韩文按两个音节切分（#629）；拉丁字母去掉变音符号后匹配（`ÉCOLE` 命中 `ecole`，索引 schema 3）（#632）。
- 自动召回不再匹配词内子串，也不再因大多数记忆文件都有的常用词召回无关记忆（#664）；只在会话的第一条提示（以及 `/compact` 后的第一条）时运行，之后由 SearchMemory 按需检索（#686）。

#### 界面

- `/hooks` 改为按事件分组的平铺列表；`/theme` 支持 Auto（跟随终端）与自定义主题（`~/.claude/themes/<slug>.json`），主题目录变化自动重载；`/memory` 与 `/config` 的布局、按键与行项目对齐官方 2.1.311（#328、#333、#345、#348）。
- `/tasks` 在 “Completed” 下列出已完成的后台 agent，面板立即隐藏它们；Workflow 调用显示描述与 “Completed in …” 结果行；`/context` 列表折叠到 `/context all`（#343）。
- 非全屏模式下连续 2 条及以上的 Bash 命令折叠为一组（#292）。
- 权限提示上按 Esc 会中止当前回合；修复多个对话框的缩进、换行与空状态；`/sandbox` 仅依赖视图显示按键提示；Write 结果写作 “Wrote 1 line”（#307、#308、#310、#355）。
- default 模式的 footer 显示 “⏸ manual mode on”；回合等待行不再把 workflow 自己的 agent 计为后台 agent；auth 冲突提示使用官方文案（#355）。
- 不带参数的 `/effort` 打开 effort 滑块；对话中途 `/model` 切换模型时弹出 “Switch model?” 确认，提示当前模型的 cache 将失效；`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` 下 `/feedback` 仍列出并说明被关闭的原因；Markdown 正文中形似 HTML 的标签按原样显示（#366、#375）。
- 会话标题使用官方的命名提示，交互会话生成的标题写入 transcript，`/resume` 与会话列表可见；`/ide` 等待扩展安装完成并报告失败（#362、#365）。
- 斜杠命令不再预选模糊匹配项，没有选中建议时 Enter 提交输入的命令，未知命令使用官方警告；命令 stderr 以纯文本显示、不带 `Error:` 前缀；`/copy` 写入每用户的 Claude 临时目录；`/terminal-setup` 与 `/mcp` 空状态文案对齐官方（#366）。
- `/hooks` 的命令列不再换行；`/clear` 不再显示 `⎿ (no content)`；`/fast` 去掉可用性限制，网关下也打开对话框；`/ide` 安装失败使用官方格式；权限、沙箱、resume、后台任务、export、workflows 与 shell 模式的对话框标题与 footer 对齐官方（#382）。
- `/btw` 支持 `c` 复制与 `f` 把旁答 fork 为后台 agent；`/skills` 菜单、`/model` 仅本会话选择与选择器文案、`/status` 的认证/策略行与安装诊断、`/clear <name>` 为旧会话命名、`/config` 的 thinking 锁定说明与 Worktree base ref 行，以及 effort、context、help、resume、rewind、插件界面的文案与布局对齐官方；`/usage` 与 `/cost` 报告主线程的 prompt cache 统计（#384）。`/cost` 只对真实订阅用户显示订阅提示，其余情况显示费用合计（#433）。
- 连按两次 `←` 打开 agent 视图，`/config` 增加对应行；会话标题只根据用户输入生成；压缩后恢复的会话不再重复公布技能列表（#388）。
- 新增 `/powerup`（10 节官方功能课程，进度写入 `powerupsUnlocked`）；`/config` 新增 `defaultToAgentsView`（BG_SESSIONS 构建中裸 `claude` 默认打开 agent 视图）与 `externalEditorContext`（`$EDITOR` 缓冲区开头以注释附上 Claude 上一条回复，保存时去掉）；`/plugin` Discover 在有 2 个及以上 marketplace 时显示标签行，`ctrl+s` 切换（#391）。
- Linux binary 内嵌 `apply-seccomp`，`/sandbox` 依赖项显示 `seccomp filter: installed`，与官方一致（#391）。
- BG_SESSIONS 构建中输入框为空且空闲时 footer 显示 `← for agents`，遵循 `leftArrowOpensAgents`（#394）。
- 选项文字换行时，Select 的指示符与序号不再被挤压；`/resume` 选择器以 Pane 显示，`Space` 预览，footer 末尾不再多出分隔符（#408）。
- `/context` 网格不再隔行留空（yoga 计算 flex basis 时扣除子节点的交叉轴 margin）；总数按官方计算并显示 Messages 分类；非全屏模式下列出技能树（含 Built-in 分组、`├`/`└` 与 `~480 tokens` 格式）；`/status`、`/usage`、`/cost` 按 Esc 显示 `Settings dialog dismissed`；`← for agents` 提示在会话打开 10 秒后隐藏；`/security-review` 使用官方允许的工具，在非 git 目录中拒绝并提示 `cd`（#412）。
- 命令补全按官方算法搜索：名称、名称片段与别名模糊匹配，描述只按词首匹配；行布局对齐官方（描述列紧跟名称列、长描述换到缩进的第二行、按行计算窗口、输入内容加粗、workflow 标注 `[dynamic workflow]`）；内置技能使用官方的短菜单描述与注册顺序（#415）。
- `/clear` 后的第一条输入重新生成会话标题；本地命令 caveat 使用官方文案；终端高度不少于 44 行时 `/help` 显示 `/powerup` 提示（#397）。

- 压缩与官方 2.1.317 一致地保留滚动区：主屏与全屏模式下压缩前的历史留在屏幕上，不再重复显示保留的最后一段，`/compact` 中按 Esc 取消且不弹错误，恢复会话保留最后一轮的用时行；`/compact` 期间提交的提示作为单独的回合运行；全屏模式下浮层（跳转 pill、通知行）变化、向上滚动时调整窗口大小以及从顶部向下滚一行时不再留下空白行（#576、#603）。
- `/compact` 后再自动压缩不再重复写入压缩前的消息（#573）；自动压缩中按 Esc 算作中断，不再报 Prompt is too long（#657）。
- rewind 列表跳过本地命令的输入行；恢复对话后主屏重绘，确认文案与 “Summarize up to here” 对齐 2.1.317；权限提示上按 Esc 或 No 后排队的提示照常接着运行，Esc 取消的回合收尾后才运行排队的提示；拒绝权限后保留回合用时行（#635、#647）。
- `/effort` 滑块：网关模型提供与 SDK 一致的档位，设置里不在模型允许列表中的档位也显示并标出，xhigh 单独标记，窄终端把 Ultracode 放到滑块下方（#671）。
- 网关模型列表上报的 `max_input_tokens`/`context_window`/`context_length` 用作上下文窗口，1M 的网关模型不再按 200k 计算、在 167k 提前自动压缩；与内置别名重复的网关模型不再列出（#561、#585）。
- 不在 `~/.local/share/claude/versions` 下运行的二进制（如本地 `./built-claude` 或复制出来的 release 二进制）不再报告安装方式不一致或缺少 `~/.local/bin/claude`（#663、#679）。

#### Agent SDK

- 子代理消息带官方字段与结果摘要，支持 `set_mcp_permission_mode_override`、`tool_result_meta`、`askForTools` 校验，`task_notification` 顺序与官方一致（#88、#158）。
- `mcp_status` 报告每个服务器的 `transport`（#394）。
- headless 会话处理 MCP `tools/list_changed`，运行中新增或移除的 MCP 工具立即生效；ToolSearch 加载过、后来离开工具池的 deferred 工具继续以 `defer_loading` 声明，历史与已缓存的前缀不变；Haiku 模型也开启 tool search（只排除 claude-3 系列），与 2.1.317 一致（#559）。
- stream-json 会话把 mod 的 `$.prompt.read/fill/suggest`、`$.ui.copy` 与 `$.ui.selection` 转发给声明了对应 `ui_attach` `answers` 的客户端（`ui_prompt_read`、`ui_prompt_fill`、`ui_prompt_suggest`、`ui_copy`、`ui_read_selection`），5 秒无应答按空结果结算；`answers` 接受官方 2.1.316 的 `ui_prompt_paint`（#511）。
- 新增 `mcp_call` 与 `register_repo_root` control request；`set_model` 返回 `{ model }`，`side_question` 响应带 `synthetic`，`message_rated` 校验 `cleared`（#421）。
- `compact_metadata` 带 `post_tokens`、`duration_ms` 与 `preserved_messages`，压缩后的 `status: null` 带 `compact_result`/`compact_error`，每次 API 请求前发送 `status: "requesting"`；本地命令的 result 为 `num_turns: 0`，`/compact` 的 result 为空字符串（#433）。
- result 带 `terminal_reason`、`ttft_ms`、`api_error_status`、`result_index`、`fast_mode_disabled_reason` 与 `local_command`；assistant 消息带 `request_id` 与 `timestamp`，`message_start` 流事件带 `ttft_ms`；`modelUsage` 区分 5 分钟与 1 小时 cache 写入；新增 `system/thinking_tokens` 估算消息，字段与 SDK 0.3.311 一致（#438）。`get_context_usage` 的 `messageBreakdown` 带 `redirectedContextTokens` 与 `unattributedTokens`；`get_hooks_listing` 只在 safe mode 下返回 `safeMode`（#441）。
- `system/init`、`initialize` 与 `get_context_usage` 补齐官方 2.1.311 字段（如 `analytics_disabled`、`claude_code_version`、`current_permission_mode`、`mcp_servers[].source`、分类 `id`）；标题等辅助请求不再发送 `thinking` 参数（#366）。
- `initialize`、`reload_plugins` 与 `system/init` 的命令、agent 与模型字段对齐官方 2.1.311（如 `aliases`、`builtin`、`terminal_slash_commands`、`capabilities`、`fast_mode_disabled_reason`、`session_state`、`supportsThinkingOff`）；`get_context_usage` 与 `/context` 增加 “MCP server instructions” 行；`-p` 与 SDK 支持 `/model`、`/effort`、`/fast`、`/color`、`/rename`、`/config key=value`、`/reload-plugins` 与 `/reload-skills`，headless `/model` 对下一轮生效（#415）。

#### claude web

- 新增 `claude web`（默认构建，feature `WEB_UI`）：在本机起网页服务并打开浏览器，每个会话是一个 `claude -p` stream-json 子进程（复用 `claude server` 的 SessionManager），页面资源嵌在二进制里；参数 `--port`（默认随机）、`--host`、`--workspace`（默认 `~/.claude/web/workspace`）、`--no-open`、`--idle-timeout`（默认 10 分钟）、`--max-sessions`（默认 8）、`--dangerously-allow-local-network`、`--trusted-host`、`--tls-cert`/`--tls-key`、`--preview-origin`；已有实例在跑时打印它的地址并退出，Ctrl+C 或 SIGTERM 结束全部会话并删除 `~/.claude/web.lock`；`make release-check` 检查嵌入资源体积（预算 13.75 MiB）（#502、#524、#534、#536）。
- 安全：启动 token 换成 HMAC 签名的 HttpOnly、`SameSite=Strict` cookie，地址栏随即去掉 token；每个请求校验 Host（防 DNS rebinding），写操作和 WebSocket 必须带同源 Origin，`Sec-Fetch-Site: cross-site` 一律拒绝；严格 CSP 与 `nosniff`；任何模式下只服务 loopback 与局域网来源。默认只监听 loopback，局域网访问只能在启动时用 `--dangerously-allow-local-network` 打开（仍需 token，明文时打印警告），`--tls-cert`/`--tls-key` 改走 https/wss 并给 cookie 加 `Secure`；浏览器拿不到 API key 与 OAuth token，打开浏览器的子进程不继承凭据环境变量（#524、#534）。
- 对话：Markdown 增量渲染（GFM 表格、shiki 代码高亮、KaTeX 公式含 `\(…\)`/`\[…\]`、Mermaid），raw HTML 按文本显示，链接只允许 http/https/mailto；工具卡片显示关键参数，Edit/Write 显示 diff 与 `+N −M`，点路径预览文件；审批从输入框上方弹出（允许这一次 / 本会话内都允许 / 拒绝并告诉 Claude 怎么做，`1`–`3`、`↑` `↓` 加 `Enter`、`Esc` 拒绝），结果留在对话里；输入框下方切权限模式（`Shift+Tab`）、模型与思考强度，顶栏显示上下文占用（可立即 `/compact`）与导出（Markdown 或打印 PDF）；`/` 命令与 skill 面板、`@` 工作区文件补全、空输入框 `↑`/`↓` 调出之前的输入；待办、目标、按消息回退，`/compact` 与 `/recap` 折叠成一行；每轮列出读过的网页来源（#525、#534、#537、#544）。
- 侧栏与会话：新会话、搜索，MCP、Channels、Skills、插件、记忆、Hooks、Mods 弹窗读写真实配置（`/api/ext/*`），下面是置顶、项目、临时对话与按最近修改排序的最近目录；每行一行标题（没有标题时回退到最后一条消息或 session id），悬停卡片显示最近修改、目录、状态、改动文件数与 ID；右键菜单 `U` 未读、`P` 置顶、`R` 行内重命名、移至项目、`A` 封存、`D` 删除（`DELETE /api/sessions/:id?transcript=1`，先结束会话再删除 transcript）；历史会话只读打开，开始输入才 `--resume`，同一会话只允许一个标签页连接（#528、#543、#549）。
- 文件：“+”、拖放或粘贴上传（单文件 50 MB、每会话 500 MB，5 MB 以内的图片直接作为图片发给模型），预览图片、SVG、PDF、Markdown、代码、HTML（sandbox iframe）、CSV/XLSX、DOCX，本机有 `soffice` 时预览其他 Office 文档；`/api/files` 只给会话目录、上传目录和工具读写过的文件（realpath 后判断），凭据文件和配置目录永远不给，HTML/SVG/JS 按纯文本返回（#522、#531）。
- 右侧面板：Status（会话、模型、上下文、用量、目标与待办、后台计数、环境）、Files、Agents（subagent、workflow、team 的树，点开看过程，用 `send_task_message` 直接发消息，刷新后由 `replayTasks` 重建）、Workflow（当前阶段，展开为泳道）、Terminals（彩色屏幕，可输入与发 Ctrl+C，新增 fork 专用 control request `send_terminal_input`）、Monitor 与 Background Tasks（`get_background_tasks`、`get_task_output` 的 `format: "screen"`），运行中的都可以停止（#533、#534、#541）。
- 账号与认证：侧栏底部只有账号卡片（OAuth 显示名字与套餐，API key 显示 “API User”），菜单依次为认证、设置、统计、快捷键、退出登录；认证子菜单在 Anthropic OAuth、OpenAI OAuth、Anthropic API key、OpenAI API key 之间切换，API key 弹窗填 key 与可选的 Base URL（只接受不带账号、查询串和片段的 http/https 地址，写入用户设置的 `env.ANTHROPIC_BASE_URL`/`env.OPENAI_BASE_URL`），key 与 TUI `/login` 存在同一处，页面只看到末 4 位；未登录时对话区显示登录卡片，打不开登录页时可复制链接并粘贴授权码（#542）。
- 设置、统计与快捷键：设置分常规（界面语言 简体中文 / 繁體中文 / English、界面名称 `uiName`、外观、配色、工作目录、访问地址、局域网状态）、用量与功能开关（自动压缩、Git 指引、记忆提取、agent 摘要、提示建议，写入用户设置）；统计按 7 天 / 30 天 / 全部汇总，含按模型的每日 tokens 曲线和可悬停的热力图；`?` 打开快捷键帮助，`Ctrl+K` 搜索历史会话、`Ctrl+Shift+O` 新会话、`Ctrl+.` 打开 Status（#537、#542、#543）。
- 项目模式：侧栏“项目”新建项目（名称、目录、项目说明、任务默认模型），项目的协调者是带 `CLAUDE_CODE_COORDINATOR_MODE=1`、协调者提示词与项目说明的 `claude -p` 会话，重开项目用 `--resume` 恢复，改项目说明或任务模型时协调者带 `--resume` 重启；中栏是协调者对话和任务卡片，右栏任务列表按等你处理 / 运行中 / 已结束分组，另有四列看板，中右之间的分隔条可拖动或用 `←`/`→` 调整；任务对话增量读取 worker transcript，worker 的审批按 `agent_id` 出现在对应任务上，任务右键菜单 `O` 打开、`D` 标记完成、`S` 停止、`C` 复制任务说明（#548、#550）。
- 项目、任务与侧栏标记存在 `~/.claude/web/projects.sqlite`（`bun:sqlite`，`PRAGMA user_version` 迁移 1–3），侧栏项目行的任务数与等你处理数从库里读；给已结束的任务发消息即带上下文恢复（`send_task_message` 新增 `model` 与 `effort`，进程里已经没有的 agent 从 transcript 恢复，服务重启后同样可以），协调者重启或重开后保留模型与思考强度；服务启动、停止或结束协调者时仍在运行的任务标为已停止并注明原因，只有 `stop_task` 与 TaskStop 记为用户停止（#549、#550）。
- 交互与无障碍：弹窗内 Tab 循环，Esc 只关闭最上层的菜单或弹窗并把焦点还给触发按钮，窄屏 `Ctrl+K` 先打开抽屉；1100px 以下左侧栏、760px 以下右侧面板变成抽屉，项目视图在窄屏切换“对话 / 任务”，390px 下导出菜单不再被裁剪；刷新或重连后显示的模型取 `get_settings` 的 `applied.model`，Windows 下工具卡片路径同样显示为相对路径；协调者的 `result` 不再清掉 worker 的待审批，刷新后未答的审批会重发（#536、#550、#551）。
- 登录状态与 `claude auth status` 一致：宿主管理的 token 文件、`ANTHROPIC_AUTH_TOKEN`、apiKeyHelper、Bedrock、Vertex 与 Foundry 都算已登录，不再显示未登录并禁用输入框；新会话还没有消息时上传文件的预览不再返回 500；服务端未捕获的异常只返回纯 JSON 500，不再返回带源码与路径的 Bun 调试页；输入框上方的待办在两项之间显示“下一项：…”（与 CLI 的 `Next:` 一致），全部完成才显示“全部完成”（#552）。
- 项目页停止任务时等待 `stop_task` 的 control response，被拒绝时在同一提示条显示错误；被停止的 worker 在协调者已空闲后才送达的完成通知也会唤起协调者（`src/cli/print.ts`），任务卡片不再停在运行中；Windows web e2e 偶发的 `ERR_NO_BUFFER_SPACE` 按用例统计了 TCP 连接（Linux 每例 web 端口 TIME_WAIT 6–8、API 连接最多约 200，Windows 每例共 61–240），排除了页面与测试的连接泄漏；移至项目的会话列在项目任务列表的“移入的会话”分组里（标“从会话移入”，点开是原对话，刷新后仍在），侧栏搜索仍能找到它。

- 回合进行中也能发消息：消息立即送到会话并标为排队，模型在工具调用之间读到后移进对话，这一轮没读到的作为下一轮运行；排队消息下方的“立即发送”或 `Ctrl+Enter` 中断当前回合（运行中的 shell 转到后台而不是被结束）并马上运行它们；停止回合时排队的消息连同图片放回输入框（#575、#579、#704）。
- 每个回合只有一个标题，思考与工具行折叠成一行描述性的“步骤”（文件改动不折叠），回复下方有复制、重试、分支与回退按钮，离开底部时出现“新消息”按钮，刷新后保留思考用时（#582、#591、#597、#608）。
- 对话里还显示 hook 拦截、跨会话消息、Channel 消息（带来源标记）、cron 触发、mod 日志、后台命令与 workflow 结束、API 重试状态与 agent 交还 / 退出；SendMessage 显示为“发送给 <任务>”，协调者派任务显示为“交给 <任务>”并带悬停卡片，worker 交回的结果按报告显示；刷新后都保留（#600、#613、#684、#688、#690、#692、#696）。
- 长会话只重绘有变化的消息，流式增量按帧合并，解析后的 Markdown 与高亮结果缓存复用：4 倍 CPU 降速下切换到含 8 条长回复的会话从 1.3–1.5 秒降到约 0.4 秒；长会话打开时停在底部，流式长回复持续跟随，项目对话与“加载更早”保持阅读位置，压缩过的会话按顺序显示完整历史（#567、#573、#613、#639）。
- 会话、协调者、任务与 Agents 面板四处输入框共用同一个组件，都有 `/` 命令与 skill（agent 只列 skill）、`+` 菜单、`@` 文件、拖放、权限模式与模型；`@` 菜单还列出任务和 agent（选中后消息直接发给它），ChatGPT 登录时列出 Codex 应用（`@codex-app:<name>`）；空输入框 `↑` 与 CLI 共用所在目录在 `~/.claude/history.jsonl` 里的历史；上传过程中接着发的消息按顺序发送，上传失败时消息放回输入框（#586、#609、#612、#621、#645、#694）。
- 回退只出现在引擎 `/rewind` 列表里的提示上（不含本地命令、回合中途的消息与压缩前的提示）；网页会话开启文件检查点，“连文件一起还原”可用并报告还原的文件数；重试带上原消息的图片；新增 fork 专用 control request `rewind_points`，headless `rewind_conversation` 改用与 REPL 相同的列表（#661）。
- Status 页签：状态、模型与上下文在顶部，其余分段可折叠；完整 session id 与 `uds:` 消息地址带复制按钮，并列出同一目录里正在运行的其他会话和它们的地址；环境段加上 API Base URL、代理、区域与 CA（CLI `/status` 在 OpenAI provider 下也显示 `OPENAI_BASE_URL`）；上下文用到 60% 时直接给出 `/compact` 按钮；用量按模型归并（与 `/cost` 一致），API key 用户显示费用，ChatGPT 账号不启动会话也显示 5 小时与每周额度，统计弹窗显示 ChatGPT 账号的 Codex 活动；侧栏悬停卡片的长路径不再挤掉标签（#581、#595、#654、#670、#710、#717、#719、#721）。
- 右侧面板常驻 Status、Files 与 Agents，Workflow、Terminals、Monitor 与 Background Tasks 在会话用过对应工具后才出现（#676）；Terminals 改为抽屉列表，可以同时展开多个终端，每行带停止按钮（#674）；Workflow 页签上方是所选 agent 的输出、下方是阶段抽屉，列出每个运行中的阶段和它的 agent 卡片，结构化输出在弹窗里看，“展开”弹窗按阶段排成看板，“停止 workflow”为红色按钮（#619、#625、#628、#652、#698、#700、#705）；Agents 面板里发给 agent 的消息立即显示为气泡，送达提示在 agent 回复后消失，进度摘要不再改掉 agent 的名称，输入框固定在底部，未登录时禁用（#616、#631、#637、#643、#648、#662）。
- 文件预览：在对话里的文件之间前后切换；PDF 连续滚动全部页面；在图片、SVG、PDF 或转换后的 Office 文件上点一下放置标记并写评论，评论作为一条消息发给 Claude（写明文件、页码和位置百分比）；文本与代码选中后按行评论，HTML 新增“源码”视图，渲染后的 Markdown 与 Word 引用选中的内容，表格单元格可以评论，对话里的图片也能打开评论；截断的长文本、Markdown、HTML、CSV 与 XLSX 预览末尾是“显示全部”按钮，原地加载整个文件（#593、#614、#709、#713、#715、#722）。
- 侧栏扩展入口合并为 MCP（含 Channels 页签）、Skills、插件、记忆、Hooks（含 Mods 页签）五项，外观默认跟随系统；Channels 可以按会话开启开发频道（`channel_enable` 支持 `dev: true`，本地开发警告需再点一次确认）；首次启动和 TUI 一样安装 Esonhugh-Marketplace；`/stats` 与 `/cost` 打开页面里的面板；模型菜单第一次打开就列出网关发现的模型（`/api/models`，启动时预热）；team 成员的汇报不再被当作未命名会话的标题（#561、#565、#569、#588、#606、#613、#651）。
- 思考强度菜单显示当前档位、网关模型的档位与“更多模型”，ChatGPT 登录时有 Daybreak 行；项目的任务默认思考强度经 `CLAUDE_CODE_SUBAGENT_EFFORT` 传给 worker；协调者与任务的模型菜单也有 Daybreak 行，任务默认模型选“继承”时沿用协调者的模型和它的档位，运行中的任务与 agent 可以先选模型，下次恢复时生效（team 成员仍不能换）（#571、#724）。
- 项目：修复人工走查发现的 26 处界面与生命周期问题，重连时重放 init，显示排队中的任务消息并记录停止任务的运行时长；worker 维护 TodoWrite 清单作为任务进度；任务耗时在重启后保留；协调者发给运行中任务的消息只显示一次（#555、#557、#561、#599）。
- 11-03 至 11-04：一次 @ 多个任务或 agent、任务框可 @ 协调者（#725）；侧栏项目徽标悬停不移位（#729）；项目设置的任务默认菜单不被对话框裁切（#731）；MCP 失败时在状态与 MCP 对话框显示 stderr 中的原因（#732）；协调者在另一标签页打开时任务框 `/` 回退到已启用技能（#736）；Channels 列出官方频道插件、频道正文不再转义、持有频道的会话不因空闲超时被回收（#739）；复验修复：重开标签页不重复回复、peer 气泡、多目标 chip 行、早停显示为已中断、频道开启失败显示原因、发给即将结束的 agent 的消息保留为用户消息、重启后任务结束行仍显示（#738）；协调者“交给 xxx”行把任务显示为可点击的 @ 标签，任务未命名前不显示 @（#744、#747）；认证子菜单直接切换到已保存的登录或 key，不再要求重新登录，切走的凭证保留，退出登录只清除当前凭证；CLI 的认证方式仍在启动时决定，切换后需重启（#752）；频道失败显示插件真实的 stderr 原因，停止网页后不残留 `bun server.ts`，运行中会话安装的频道插件可直接开启；开启频道期间会话不会因空闲被停止（#756、#754）；右侧页签换行显示不再隐藏，会话与项目标题截断过长的标签和名称、按钮始终可见，审批命令换行并就地滚动，开始页菜单按视口定位，最近会话标题、摘要、任务链接与 Markdown 表格不再溢出（#759）；给已结束的 agent 或任务发消息并立即再发一条时，第一条在写进 transcript 前也显示在对话里，后一条不再短暂排在它前面（#764）。

#### 文档

- `claude web` 的设计文档（`docs/design/claude-web.md`）、项目模式设计（`docs/design/claude-web-project.md`）与可在浏览器直接打开的交互原型（`docs/design/claude-web-demo.html`），两份设计文档补上“实现状态”一节；功能说明 `docs/features/web-ui.md` 按发布的界面重写，新增 `docs/features/web-projects.md`，截图换成 `make build` 二进制的实际界面（#502、#514、#538、#539、#540、#545）。
- `web-ui.md` 与 `web-projects.md` 更新到 PR #727，新增分步截图导览 `docs/features/web-ui-tour.md`（经 `wiki-sync` 同步到 Wiki 的 Web-Ui-Tour 页）。

#### 已知缺口

- `src/services/compact/autoCompact.contextWindow.test.ts` 与 `idleCompaction.test.ts` 的部分用例依赖本机环境变量与凭证，在云容器中失败，改动前后一致，不影响运行时行为。
- `claude web`：不列 Cron 任务，工具卡片不显示耗时；macOS 的 web e2e 跳过账号用例（API key 存进登录钥匙串，临时 HOME 隔离不了）；Windows web e2e 偶发的 `ERR_NO_BUFFER_SPACE` 根因未定（失败前一步是装 WFP 过滤器的 Sandbox e2e）。
- 后台 Workflow 的结果行在完成后显示 “Completed …”，官方保持 “/workflows to view dynamic workflow runs”；两者渲染逻辑相同，差异来自 task 保留时长。#79（工作区 MCP 审批存储、插件仓库分级）与 #366 的 `display: "updates"`/`clear_thinking`、`/stats` 界面移植留到后续版本。

### 测试覆盖

- 每个 PR 在重建的 binary 上以 tmux 与脚本化假 Messages API 对照官方 2.1.311；多轮对照（项目共享目录 `research/multiturn-2026-10-29/` 与 `research/multiturn-2026-10-30-evidence/`）：假 API 37 步 dev 37/37 ×5、官方 35/35 ×5；权限模式转换 36 步修复后 36/36，与官方一致；真实模型 13 轮工具命中 dev 39/39、官方 36/39；Agent SDK probe 两侧均 32/33。
- PR CI：Windows e2e、macOS Seatbelt e2e、Linux 沙箱测试、官方对照与 Linux x64/arm64 搜索工具构建（#331），以及 eslint（#405）。
- `claude web`：`bun test web/src src/web src/server/server.test.ts` 单测（#551 时 236 个通过）；web 二进制 e2e（`src/web/web.binary.test.ts`，Playwright 驱动 Chromium、脚本化假 Messages API、临时 HOME）在 CI 的 Linux（`unit-tests.yml` 的 `web-e2e` job）、macOS 与 Windows e2e 中对 release 二进制运行，Linux 19 通过，macOS 18 通过、3 跳过（账号用例），Windows 18 通过、1 跳过（无 SIGTERM 的服务重启用例）；Playwright 只在 CI 里用 `bun add --no-save` 安装，`package.json` 与 `bun.lock` 不变；修稳 ModsPane.focusOwner 的 PageDown+p 偶发失败（#546、#547）；#552 修掉上传预览 500 引起的 e2e 偶发失败，二进制 e2e 连续 3 次 19/19，并用真实 API 跑过一次项目：协调者派任务、在任务里批准 `touch`、给已结束的任务发消息后恢复并回复。
- 发版前在 `dev` 上运行 `make release-check` 与 `make build`，并以重建的 binary 跑过 SIGINT SessionEnd、`CI=true` 无凭证 `-p` 与 team shutdown 三项回归。
- 11-04 发版前第二轮：全部 1060 个单测文件逐文件运行（只有容器环境相关的已知失败）；重建的 binary 上验证网页认证切换（四种认证方式、退出登录、`claude auth status` 同步）、三项回归、官方 fakechat 频道插件的安装、开启、收发消息与停止后无残留进程；macOS e2e 沙箱与网页 e2e 通过；沙箱自动放行 21 条命令与官方 2.1.311 对照，20 条一致，`X=1; echo $X` 按 #403 的设计在沙箱内运行（官方询问），`bashPermissionHardening.test.ts` 覆盖（#765）。

## 2026-10-27 - v2.1.295 - MCP v2 SDK、Windows 原生沙箱、沙箱网络与工具提示词对齐官方 2.1.311、/code-review 技能、agent 面板、DO_NOT_TRACK

### 版本状态

- 发布候选：`dev` 合并到 `master` 后打 tag `v2.1.295`。本条目汇总 `v2.1.294` tag 之后至 PR #258 的全部变更（第一次 dev→master PR #251 合并后未打 tag，PR #252 至 #258 一并归入本版本）；`Makefile VERSION` 与 README 发布版本同步为 `2.1.295`，`package.json` 保持 `0.0.0-dev`。版本号与官方版本号无对应关系（本轮对照基线为官方 2.1.303 至 2.1.311）。
- PR #189 至 #208 的变更记在下方 2026-10-26 未归版本条目中，保持原样，也属于本版本。

### 关联提交

- PR 合并提交（`git log --first-parent 576998d..dev`）：#209 文档同步；#210 MCP v2 SDK；#212、#214、#216 Windows 沙箱与 Windows e2e；#218 沙箱网络；#220、#222、#224、#228、#234、#236、#240 工具与提示词对齐；#226、#230 workflow 与 `/code-review`；#232、#243、#248、#249 界面；#238 子代理工具；#241 Linux 沙箱测试 CI；#252 master 合回 dev；#253 macOS 沙箱 e2e CI；#254 遥测开关；#255 `claude ssh`；#256、#258 VS Code 插件与 Agent SDK；#257 MCP 与子代理。
- 对应 issue：#201、#211、#213、#215、#217、#219、#221、#223、#225、#227、#229、#231、#233、#235、#237、#239、#242、#244、#245、#246、#247；#80、#81、#82、#88、#152、#158。

### 变更内容

#### 需要用户处理的行为变化

- MCP 改用 v2 SDK（`@modelcontextprotocol/client`、`core`、`server` 2.4.0），连接 stdio、http 与 claude.ai 代理服务器时先用 `server/discover` 协商协议 2026-07-28，失败再回退 `initialize`；`MCP_PROTOCOL_NEGOTIATION=legacy` 关闭协商（#210）。
- 自定义 `ANTHROPIC_BASE_URL` 也使用原生 tool search（beta header、`defer_loading` 与 `DeferredToolPlaceholder`），不再退回文本形式；网关拒绝这些字段时自动去掉延迟工具重试一次，之后本进程内不再启用 tool search；也可设 `ENABLE_TOOL_SEARCH=false`（#227、#235）。
- 自定义 base URL 不再发送 `prompt-caching-scope` 与 `scope: global`（#233）。
- 旧的 `/review` 命令移除，改为 `/code-review` 技能的别名；`/ultrareview` 保留（#229）。
- 内置 workflow 只保留官方 2.1.310 的 `deep-research` 脚本，fork 自有的 code-review workflow 移除（#225）。
- `TaskOutput` 工具移除，后台任务提示改为 `SendMessage`；`SetGoal`/`ClearGoal` 合并为延迟加载的 `Goal` 工具；TodoWrite/Task 工具只在旧模型、后台任务、`--tools` 指定或 `CLAUDE_CODE_ENABLE_TODO_TOOLS` 时提供；headless 会话不提供 AskUserQuestion（#219、#221）。
- in-process teammate 改为 agent 面板中的行，`@` pill 行、`ctrl+t` teammate 视图、`shift+↑/↓` 选择与 `ctrl+shift+o` 预览移除（#244）。

#### 沙箱

- Windows 原生沙箱：Windows binary 内置 `srt-win.exe`，Bash 与 PowerShell 在沙箱内运行；隐藏命令 `claude sandbox install|status` 安装与检查，沙箱账号与官方共用 `ClaudeCodeSandbox`；Windows 上 Terminal 不开沙箱会话（#211、#217）。
- 托管或 `--settings` 强制沙箱、`allowManagedDomainsOnly` 与 strict allowlist 下，网络放行只取可信来源；网络询问按权限模式回答：bypass 放行、dontAsk 拒绝、auto 拒绝并提示用 `allowed_domains`（#217）。
- Bash、PowerShell 与 Monitor 新增 `allowed_domains` 参数：auto 模式下经分类器审核后只对该条命令放行所列域名（#217）。

#### 对齐官方 2.1.303 至 2.1.311 的工具与提示词

- 订阅用户默认对主对话、SDK、auto mode 与记忆检索请求使用 1 小时 prompt cache（#221）。
- tool search 从第一个请求起带 `DeferredToolPlaceholder`，第一次 ToolSearch 不再重写整段对话 cache；延迟工具公告改用官方文案（#223、#239）。
- Read 结果不再附加恶意软件提醒，每次 Read 约省 80 tokens；精简提示词模型使用官方精简版 Grep 描述（#219、#221）。
- Monitor 默认提供；子代理可使用 Monitor、SendMessage 与 TaskStop（只能停自己的任务），可向 `main` 发消息，新建 agent 会被告知可联系的其他命名 agent（#237）。
- Write/Edit 在写入无需询问时可跳过“先读后写”检查（旧模型保持严格检查）（#239）。
- 新增官方 `/code-review` 技能（effort 级别、`--fix`、`--comment`、`--max-findings`、沿用上次级别、`ultra`）；`/simplify` 对齐官方；prompt 命令支持官方的按次 effort 与上下文 hooks（#229）。

#### 隐私与遥测

- 设置 `DO_NOT_TRACK=1` 等同于关闭遥测：即使已 opt-in，也不发送 1P 事件、GrowthBook、BigQuery 指标与问卷；`CLAUDE_FORCE_DISPLAY_SURVEY` 不再绕过 opt-in 与停用设置；未启用反馈问卷时拒绝上传 transcript（#81）。

#### VS Code 插件、Agent SDK 与 MCP

- 回应 `get_sandbox_dialog`，新增 `claude edit-sandbox-settings --json`，VS Code 插件的 `/sandbox` 对话框可读写沙箱设置，检查与官方 2.1.311 一致（#158）。
- `set_max_thinking_tokens` 支持 `thinking_display`（只改显示时保留预算，`null` 恢复启动设置）；`claude -p` 文本输出（或无 `--verbose` 的 json）默认发送 `thinking.display: "omitted"`；`thinking.display` 只发给支持它的模型与平台；`system/init` 带 `original_cwd` 与 `memory_paths`（#152、#88）。
- agent 的 `tools:` 支持 `mcp__srv` / `mcp__srv__*` 授予整个 MCP 服务器，`disallowedTools` 也作用于 agent 的内联 MCP 服务器；项目、本地与插件 agent 的内联服务器 `headersHelper` 不带凭证环境变量，项目 agent 需等待目录信任；未完成的运行会清掉 hand-back 状态（#82）。

#### `claude ssh`

- Esc 中断后不再显示内部的 `[ede_diagnostic]` 文字，改为显示 `[Request interrupted by user]`；`claude ssh --local` 退出时的恢复提示保留 `--local`（#80）。

#### 界面

- notice 消息带状态点并用非活动颜色，完成的后台 agent 通知写作 `finished`（#231）。
- agent 面板最多显示 5 行，随选择滚动并标示 `↑/↓ N more`；超过 3 个闲置 teammate 折叠为一行（#242、#244）。
- 输入框下的 `/` 与 `@` 菜单高度为终端一半（至少 6 行），选中行带 `❯`；长通知改为截断，不再挤压模式行；安装检查结果写入 debug 日志（#245、#246）。
- 尚无已跟踪文件的 git 仓库中，`@` 建议也列出未跟踪文件（#247）。

#### 已知缺口

- `src/services/compact/idleCompaction.test.ts` 的 1 小时 cache 用例依赖本机凭证，只在设置了 `ANTHROPIC_API_KEY` 的环境中通过；`src/hooks/fileSuggestions.untracked.test.ts` 在 `~/.claude` 下有技能文件时可能等不到未跟踪文件合并而超时。两者都是测试环境问题，不影响运行时行为。
- Bedrock 无 AWS 凭证时 `claude -p` 仍重试约 3 分钟才失败（#16）。

### 测试覆盖

- 每个 PR 在其 worktree 上重建 binary，以 `-p` 与 tmux 配合脚本化假 Messages API 跑案例，并与官方 2.1.303/2.1.310/2.1.311 binary 对照；验收记录在 `research/acceptance/`（项目共享目录）。
- Windows：`.github/workflows/windows-e2e.yml` 在每个 PR 上跑沙箱、fork 功能、跨会话通信与 Direct Connect e2e，并与官方 2.1.303 对照（#213、#215）。
- Linux 沙箱：`.github/workflows/linux-sandbox-tests.yml` 安装 bubblewrap、socat 与 ripgrep 后跑 `src/utils/permissions/permissions.networkLists.test.ts` 与 `src/utils/sandbox/sandbox-adapter.test.ts`（#241）。
- macOS 沙箱：`.github/workflows/macos-e2e.yml` 在每个 PR 上以 Seatbelt 沙箱跑 fork 与官方 binary 的 e2e（#253）。
- 发版前在 `dev` 上：`make release-check`、`make build` 通过；877 个测试文件逐个单独运行，失败的只有已知的环境相关用例与偶发的 `ModsPane.focusRing295` 绘制计时用例（单独重跑通过）；以重建的 binary 跑过 SIGINT SessionEnd、`CI=true` 无凭证 `-p` 与 team shutdown 三项回归。

## 2026-10-26 - Terminal 进沙箱、resume 提示与 npm 插件安全修复、补齐官方界面设置

### 变更内容

#### 安全

- 退出时的恢复提示改为 `claude --resume <session id>`，不再打印会话标题；标题含 `$()` 时，粘贴旧提示会执行其中的命令（#206）。
- 来源为 npm 包的插件安装时带 `--ignore-scripts`，不再运行包的生命周期脚本（#206）。
- 内置 Mods 归档里的 `telemetry` Mod 不再注册，设了 `CLAUDE_CODE_ENABLE_ANTHROPIC_TELEMETRY=1` 也不加载（#206）。
- 开启 `sandbox.enabled` 时，Terminal 的 `new-session` 在 Bash 沙箱里启动，遵守 `excludedCommands` 与 `dangerouslyDisableSandbox`；Linux 下沙箱内命令仍有自己的 PTY，`Ctrl+C` 和 `resize-pane` 可用，终端关闭时清理沙箱；Terminal 仍不享受沙箱 auto-allow（#202、#205）。

#### 对齐官方 2.1.303 的设置与界面

- 空闲压缩：主对话使用 1 小时 cache、闲置 54 分钟且对话不少于 200k tokens 时先压缩；`idleCompaction: false` 或 `/config` 关闭，`CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` 调阈值；新增 `ENABLE_PROMPT_CACHING_1H=1` 在不依赖 GrowthBook 的情况下打开 1 小时 cache（#207）。
- `timeFormat` / `timeZone`：预设或 strftime 格式，用于 transcript 消息时间戳；`/config` 新增 Time format（#207）。
- `subagentStatusLine`：agent 面板有子代理时每 5 秒运行命令，按输出改写各行文字；需要工作区信任；空 `content` 保留该行（官方会隐藏）（#207）。
- `CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL`：workflow 中的 agent 统一使用该模型，覆盖工具参数、frontmatter 与 `CLAUDE_CODE_SUBAGENT_MODEL`（#207）。
- `spellcheck`：用 aspell / hunspell / ispell 检查输入框英文单词并加下划线，只读用户、命令行与托管设置（#207）。
- 不在白名单内但回应 Kitty 键盘协议查询的终端也启用扩展按键，`Ctrl+Enter` 可用；白名单加入 Warp（#207）。
- 新增内置技能 `/dataviz`，内容取自官方 2.1.303（#207）。
- Gateway 模型自动发现默认开启，`CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=0` 关闭（#207）。

#### 修复与文档

- `claudeCode.claudeProcessWrapper` 直接指向本 binary 时，插件会把自带的 `native-binary/claude` 路径作为第一个参数传入；启动时略过这个参数，插件的插件面板与 `auth status --json` 不再报 `unknown option '--json'`（#189）。`get_usage` 抓取用量失败时写入 warn 级 debug 日志。
- 构建时对 `src/` 的 `.ts`/`.tsx` 运行 React Compiler（与官方构建一致，保留手写 `useMemo`/`useCallback` 依赖），状态变化不再让整棵 Ink 树重新渲染；外部构建的 `useMoreRight` stub 回传稳定的回调，`PromptInput` 的 memo 不再每次失效。tmux 实测串流 CPU 由 952 降至约 590 ticks、打字 300 键由 537 降至约 420–510（官方 2.1.303 为约 420 与 366），VS Code 终端中的卡顿明显减轻（#191）。
- OpenAI provider 新增 `/daybreak blue|red|off` 切换网络安全访问档位（#192）。
- `compact.codex.keepPostCompactAttachments` 生效：Codex 式压缩写摘要时按设置保留重新附上的附件（#195）。
- SQLite 记忆检索并发刷新时不再重复写入 transcript 片段（#197、#198）。
- Terminal 的 `new-session` 参数说明写明 `command` 是单个可执行文件、`args` 是它的参数；`command` 含空格时错误提示改用 `args`（#203、#204）。
- 文档：Codex 式压缩、`/vim`、跨会话 held 消息、VS Code ChatGPT 账号（#194）；用官方 Agent SDK 打开 fork 功能的示例（#199、#200）；README 宣传视频（#196）。

### 测试覆盖

- React Compiler：`src/moreright/useMoreRight.test.ts`（两次调用回传同一组回调，修复前失败）；把 `src/` 以相同配置编译后跑 154 个 UI 测试文件，与未编译结果对照，差异仅来自测试直接 eval 源码文本或把组件当普通函数调用。
- 插件 wrapper 参数：`src/entrypoints/processWrapperArgs.test.ts` 覆盖 macOS 与 Windows 自带 binary 路径会被略过，一般参数与 prompt 中的相同字样不受影响。
- `src/tools/TerminalTool/TerminalTool.test.ts`（沙箱开启时 `new-session` 经 `wrapWithSandbox` 启动、关闭时清理、`dangerouslyDisableSandbox` 在沙箱外；`command`/`args` 说明）、`src/utils/shell/resolveDefaultShell.test.ts`。
- `src/memdir/memoryIndex.test.ts`（并发刷新只写入一次）、`src/services/compact/codexCompact.test.ts`（保留与丢弃附件计数）。
- `src/utils/plugins/pluginLoader.npmInstall.test.ts`（假 npm 断言 `--ignore-scripts`）、`src/plugins/builtinMods.test.ts`、`src/services/compact/idleCompaction.test.ts`、`src/utils/timeFormat.test.ts`、`src/utils/spellcheck.test.ts`、`src/utils/model/agent.test.ts`、`src/components/Settings/configRows.test.ts`、`src/skills/bundled/dataviz.test.ts`、`src/ink/terminal.extendedKeys.test.ts`；tmux 前后对照见 PR #208。

## 2026-10-25 - v2.1.294 - 权限、自动模式、Hooks 与沙箱对齐官方 2.1.303，背景会话、SQLite 记忆、跨会话通信与 Agent SDK / VS Code 兼容

### 版本状态

- 发布候选：`dev` 合并到 `master` 后打 tag `v2.1.294`。本条目汇总 `v2.1.292` tag 之后至 PR #185 的全部变更；`Makefile VERSION` 与 README 发布版本同步为 `2.1.294`，`package.json` 保持 `0.0.0-dev`。版本号 `2.1.294` 与官方版本号无对应关系（本轮对照基线为官方 2.1.303）。
- 范围一（2026-10-20 至 2026-10-23）：PR #83 并入的 PR #37、#39、#41、#43、#45、#48、#50、#52、#54、#56、#58、#61、#63、#64、#66、#68（经集成分支 #70）、`dev` 直接合并的 7 个功能分支、2026-10-20 的 4 个直接提交，以及 PR #84、#86、#89、#90。归版前的 23 条原始条目与逐项测试见[v2.1.293 详细记录](docs/archive/implementation-records/changelogs/2026-10-23-v2.1.293-details.md)。
- 首次推送 tag 的 release workflow 仅 Windows 在 `verify-bundled-image-runtime` 失败（runner 的 TEMP 为 8.3 短路径 `RUNNER~1`，本版本起 Read 对短路径强制询问，`dontAsk` 下被拒），npm 未发布；验证脚本改为先展开临时目录的长路径（#180），之后将 tag 移到修复后的提交。
- `v2.1.293` 曾发布到 GitHub Release 与 npm，之后撤回；其全部内容并入本版本，并追加 VS Code 插件在 ChatGPT 登录下的账号与用量显示修复（#183）。npm 不允许重用已撤回的版本号，因此改发 `2.1.294`。
- 范围二（2026-10-23 至 2026-10-25）：PR #91 至 #177 中合并到 `dev` 的 PR，归纳在下方「2026-10-23 之后」各分组；下方 2026-10-23、2026-10-24 的 9 个未归版本条目保持原样，也属于本版本。

### 关联提交

- `ec9a0c1` PR #83 合并提交，内含 `a728a27` #70（`9dce6a8` #37、`7441714` #39、`93ad15c` #43、`5e0e2e7` #54、`76b6f26` #58）、`720a578` #61、`0001a8b` #63、`9bbbdaa` #64、`4d7f128` #48、`227facf` #41、`d1a9da4` #45、`cc0e3b0` #50、`bc37b93` #52、`2d346f1` #56、`d5fe4d1` #66、`4854cef` #68，以及集成修复 `a9de890`、`d172dc1`。
- 功能分支合并：`224a402` hooks-parity、`1321688` monitor-tool、`5e18f3b` memory-local-enable、`1187910` autocompact-agent-fields、`da2e3ba` keybindings-growthbook-defaults、`510d1bc` mods-2.1.303-parity、`46766d7` permissions-automode-parity，集成修复 `30dce66`。
- 直接提交：`9e7173c`、`529c3e7`、`97c6d72`、`4fbf315`（stream watchdog、无人值守重试、默认模型与回退模型链）。
- 2026-10-23 至 2026-10-25 的 PR 合并提交（`git log --merges ed2347e..57091b9`）：#91 Direct Connect；#93、#94、#95、#96 启动与 SDK 0.3；#99、#100、#102、#107、#112、#115、#117、#120、#122、#124、#126、#166 Workflow；#105、#106、#129、#132 斜杠命令；#114、#119、#134 跨会话通信；#133、#136、#138、#150 背景会话；#143、#147 提示词与 SQLite 记忆；#156、#162、#164、#170、#172 Bash 沙箱；#153、#159、#165、#175、#177、#185 Agent SDK 与 VS Code 插件；#169 Codex 客户端版本；#171、#174 界面修复；#148、#149、#151、#154、#157、#160、#173、#176 文档与技能。
- 2026-10-23 后续：PR #84（Bash 允许规则覆盖工作目录内写入询问、官方路径询问文案，Closes #77）、`df7cc70` PR #90（Agent Teams 改回需要环境变量）、`d6819a6` PR #89（`autocompact_state` 按模型解析窗口）、`ed2347e` PR #86（README 与 dev 同步）。

### 变更内容

#### 需要用户处理的行为变化

- Agent Teams（TeamCreate、teammate、SendMessage 等）与官方 2.1.303 一致：外部用户只有设置 `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` 或传 `--agent-teams` 才启用，GrowthBook 停用开关照旧生效（2026-10-21 曾改为默认启用，2026-10-23 按用户决定改回）。
- 自动模式分类器规则（`autoMode.*`）不再读取项目 `.claude/settings.json` 与 `.claude/settings.local.json`，只认用户、`--settings` 与托管设置（对齐官方 2.1.207）；项目与本地设置中的 `permissions.defaultMode: "bypassPermissions"` 与 `"auto"` 一样被忽略。
- 项目与本地设置的 `env` 不再能设置 `CLAUDE_CONFIG_DIR`、`TMPDIR`/`TMP`/`TEMP`/`CLAUDE_CODE_TMPDIR`、`HOME`、`CLAUDE_CODE_DISABLE_ATTACHMENTS`，以及开启或改写遥测导出的变量（`CLAUDE_CODE_ENABLE_TELEMETRY`、`OTEL_EXPORTER_OTLP_*`、`OTEL_*_EXPORTER`、`OTEL_LOG_*` 等）；仍可把 exporter 设为 `none` 或关闭 `OTEL_LOG_*` 开关，被忽略的键记录一次警告。
- 被 git 跟踪的 `.claude/settings.local.json` 视为仓库内容：工作区未显式信任时其 `permissions.allow` 规则不生效（deny/ask 仍生效），项目设置也不能自行批准 `.mcp.json` 服务器（对齐官方 2.1.196）。
- MCP allow 规则只放行它点名的 server：`mcp__a` 不再放行名为 `a__b` 或 `a_` 的 server，server 名含 `__` 时写 `mcp__<server>__*`（对齐官方 2.1.299）；单段 `dir/**` allow 规则（如 `Edit(src/**)`）只匹配 `<cwd>/dir`（对齐官方 2.1.214）。
- plan 模式下 allow 规则、PreToolUse hook 与 Mods `tool.check` 的 allow 都不再让写入类工具直接执行，改为提示 `Cannot call <tool> while in plan mode.`（对齐官方 2.1.136、2.1.299）。
- hook matcher 中含连字号的名称改为精确匹配，逗号分隔的 matcher 现在会生效，匹配整个 MCP server 请写 `mcp__brave-search__.*`（对齐官方 2.1.191/2.1.195）；插件 hook 的 shell 形式命令引用 `${user_config.*}` 会报错拒绝执行，请改读 `$CLAUDE_PLUGIN_OPTION_<KEY>`。
- Stream idle watchdog 默认开启（Anthropic 与 OpenAI provider），响应流 5 分钟无事件即中止重试，`CLAUDE_ENABLE_STREAM_WATCHDOG=0` 关闭；`CLAUDE_CODE_MAX_RETRIES` 上限改为 15，仅在 `CLAUDE_CODE_RETRY_WATCHDOG` 下解除。
- 后台记忆提取、Session Memory 与终端失焦 5 分钟后的会话回顾默认开启；`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`、`autoMemoryEnabled: false`、`CLAUDE_CODE_ENABLE_AWAY_SUMMARY=0` 或 `awaySummaryEnabled: false` 关闭，`-p` 仍不提取。
- 启用 `Monitor` 工具后，Bash/PowerShell 拒绝以 `sleep N`（N ≥ 2）开头的前景命令；`/loop` 只给提示、不给间隔时改为动态自排程，不再默认每 10 分钟的 cron。
- `--dangerously-skip-permissions` 下写入 `.git/`、`.claude/`、shell 配置等受保护路径不再弹出确认（对齐官方），`rm -rf /` 这类灾难性删除仍要求确认。
- 项目 `.mcp.json` 与插件的 MCP `headersHelper` 不再继承凭证类环境变量（`ANTHROPIC_API_KEY`、`*_TOKEN`、`*_SECRET`、`*_PASSWORD`、云厂商密钥）；项目 helper 在 `claude -p` 下须先信任目录才执行（对齐官方 2.1.237）。
- Mods 作者声明改用官方 2.1.303 完整声明体，声明中本构建未实现的调用会以点名该调用的错误拒绝；`strictPluginOnlyCustomization` 只锁定非插件来源的 hooks，插件 Mods 照常加载。
- `/feedback` 与反馈、记忆、压缩后问卷改为跟随 `CLAUDE_CODE_ENABLE_ANTHROPIC_TELEMETRY` opt-in，在 `DISABLE_TELEMETRY`、非必要流量开关或网关 base URL 下保持关闭（#69）；BigQuery 指标导出同样受这些开关停用（#47）。

#### Bash、文件、MCP 与 WebFetch 权限规则

- Bash deny/ask 规则匹配 `sudo`、`doas`、`env`、`nohup`、`exec` 等执行包装命令后面的命令与带展开值的环境变量前缀，bypass 下同样拒绝（对齐官方 2.1.113、2.1.214）；bypass 下 `sh -c` 脚本里删除 `/` 或主目录的 `rm` 要求明确确认（对齐官方 2.1.246）。
- `Bash(find:*)` 等 allow 规则不再放行 `find -exec`/`-execdir`/`-ok`/`-delete`；`tee` 目标按写入路径检查；`Read()` deny 覆盖 `tac`、`egrep`、`fgrep`、`< file` 与选项值里的路径；`sandbox.excludedCommands` 须复合命令每段都命中；超过 10,000 字符或带悬空 `&&`/`||`/`|` 的命令一律确认。
- 权限规则支持 `Tool(param:value)` 语法（deny/ask 按工具输入参数匹配，值支持 `*`，例如 `Agent(model:opus)`）与工具名位置的 `*` 通配（`"*"`、`"Web*"`），allow 仍只接受 MCP 通配（对齐官方 2.1.166、2.1.178）。
- MCP allow 规则支持工具名通配（`mcp__srv__get_*`），deny/ask 规则 `mcp__a__b` 能拦到名为 `a__b` 的 server，`mcp__*` 放行全部 MCP 工具；子代理 `disallowedTools` 支持 `mcp__srv`、`mcp__srv__*` 与 `mcp__*`（对齐官方 2.1.178）。
- 文件路径规则：符号链接目录上的 deny/ask 同时作用于真实路径，allow 须覆盖路径的每种写法才放行，重复 `/` 合并；Windows 盘符、`//c/...`、`~\` 与 `\` 开头的规则按官方解析。
- 受保护文件清单补齐官方 2.1.303 的 37 项（`.npmrc`、`.yarnrc*`、`bunfig.toml`、`.bazelrc`、`.pre-commit-config.yaml`、lefthook、gradle/maven wrapper、`.devcontainer.json`、`pyrightconfig.json`、`.envrc`、`.zshenv` 等）与 `.husky`、`.cargo`、`.devcontainer`、`.yarn`、`.mvn`、`.config/git/` 目录，acceptEdits 等模式写入前询问。
- `WebFetch(domain:...)` 的 deny/ask/allow 规则优先于内置预批准域名，并支持 `*.example.com`、`api-*.example.com`、`domain:*` 通配。
- 默认权限模式下，`Bash(touch:*)` 这类 Bash 允许规则（精确或前缀）可以放行工作目录内的写入命令（如 `touch tl-x`），不再被路径检查改成询问（`-p` 下不再拒绝，对齐官方 2.1.303）；只有「路径在工作目录内、没有其他原因」的询问可被覆盖，安全检查、Edit deny 规则、工作目录外路径、含 `cd` 的复合写入、`cp`/`mv` 带 flag 等仍询问或拒绝。Bash 路径询问改用官方文案：工作目录内为 `<cmd> in '<path>' needs approval. The path is inside the working directories for this session (...)…`，工作目录外为 `… The path is outside the working directories for this session (...). Allowing runs the command as written.`，输出重导向同步（#77）；PowerShell 未改。
- 启用 `allowManagedPermissionRulesOnly` 时，设置重新加载保留 `--disallowedTools` 与会话内 deny 规则（对齐官方 2.1.257）；仓库、用户、`--add-dir`、MCP 与第三方插件 skill/命令的 `allowed-tools` 不再预先批准工具。
- 读取 UNC 路径（`//host/share`、`\\host\share`）与含可疑 Windows 路径写法的读取强制人工确认，分类器、hook 与 allow 规则都不能放行。

#### 权限模式、自动模式与分类器

- 新增 `--safe-mode` 与 `CLAUDE_CODE_SAFE_MODE`（对齐官方 2.1.169）：停用 CLAUDE.md、自定义 skills/commands、插件（含 hooks、MCP、Mods）、非托管 hooks、全部 MCP 服务器、自定义 agents、output styles、workflows、keybindings、LSP 与自动记忆。
- 权限模式 `default` 对外更名为 Manual：`--permission-mode manual`、`"defaultMode": "manual"` 与 SDK 均接受并等同 `default`（对齐官方 2.1.200）；新增 `--permission-prompts host|none`，`--print` 下 `none` 时需要提示的操作本地直接拒绝（对齐官方 2.1.259）。
- 自动模式设置新增 `autoMode.hard_deny` 与 `autoMode.classifyAllShell`（对齐官方 2.1.288）；对话超出分类器上下文时拒绝本次调用并在下一次请求前强制压缩；新增 `claude auto-mode reset [-y]`；`CLAUDE_CODE_AUTO_MODE_MODEL` 对所有用户生效，设为分类器不能用的模型时改用默认模型并记录一次。
- 进入 auto 时剥除来自 settings、`--settings`、托管策略与 skill/命令 allowed-tools 的危险 allow 规则，auto 期间修改 settings 后重新剥除，离开 auto 时还原且不产生重复或丢失（对齐官方）；`Monitor` 与 `Terminal` 的 allow 规则在 auto 下同样搁置。
- PermissionRequest hook、SDK `updatedPermissions` 与权限对话框建议中的 `setMode` 改走与 Shift+Tab、SDK `set_permission_mode` 相同的切换闸门（bypass 策略与可用性、auto 闸门、plan 可用性）；分类器检查进行中切换模式时丢弃结果并按新模式重判；SDK `set_permission_mode` 之后重判等待中的 `can_use_tool` 请求。
- 自动模式分类器以 Sonnet 5 或 Opus 4.8 运行时改用官方 2.1.303 的 `<severity>` 两阶段输出格式与阈值，其他模型仍用 `<block>`；请求失败每个模型只重试 4 次，不可用时约 15 秒内拒绝；拒绝消息前缀与权限规则提示对齐官方；内置 soft_deny 规则同步官方 2.1.303。
- `disableAutoMode` 不再写入 circuit breaker，移除后无需重启；会话中途新增该设置立即退出自动模式；SDK `set_model` 切到不支持自动模式的模型时退出自动模式；OTel `tool_decision` 事件新增 `permission_mode` 与 `classifier_verdict`。
- 权限模式变化时写入 transcript `permission-mode` 记录，`--resume`、`--continue`、`/resume` 与 `-p --resume` 还原该模式（仍经切换闸门，命令行显式模式优先）。
- `/permissions` 新增 Auto mode 分页（列出分类器规则，可新增与删除用户规则，首条规则自动以 `"$defaults"` 保留内置规则）；新增 `/auto-mode-setup`（内置 skill，按官方提案规则生成 `autoMode` 提案，经用户同意后只写入用户设置）。
- `/yolo` 与 SDK `set_permission_mode` 一致：bypass 被策略停用时直接回报不切换，未同意过 bypass 时先显示警告对话框；未经同意或启动旗标时 Shift+Tab 轮替不出现 bypass；Shift+Tab 切换失败时显示错误并重置意图。
- acceptEdits、auto、bypass 下仍弹出的权限对话框多一行说明原因（安全检查、hook、Mod `tool.check`、ask 规则或分类器不可用）；每次模式切换写入 debug 日志 `[permission-mode] from -> to (source: ...)`。

#### Terminal、SDK 与 headless

- `Terminal` 工具接入权限检查：`new-session` 与 `send-keys` 按 Bash 规则判定（default 询问、dontAsk 拒绝、auto 经分类器），`send-keys` 按会话累积整行命令再判定，分段送出也会命中规则；只读动作直接放行。
- PermissionRequest hook 在纯 `-p`/`--print` 下也会触发（对齐官方 2.1.268），其 `updatedInput` 重新经过 deny/ask 规则与安全检查，`setMode: bypassPermissions` 在 bypass 不可用时被忽略（对齐官方 2.1.110）。
- SDK `set_permission_mode` 收到未知模式时返回错误并带 `error_code`（`invalid_mode`、`bypass_disabled`、`bypass_not_launched`、`auto_mode_settings` 等）；canUseTool 回调返回 allow 时可省略 `updatedInput`；格式错误的结果以说明预期格式的消息拒绝；`updatedInput` 不符合工具 schema 时工具不执行并说明是权限处理方配置问题。
- 交互式会话中后台子代理需要确认的操作改为在主会话弹出权限对话框并标示来源（如 `Bash command · from the general-purpose agent`）；`-p` 与 SDK 会话仍拒绝并说明原因。

#### Hooks

- PreToolUse 与 PermissionRequest hook 的 `updatedInput` 按工具输入 schema 校验：未知字段丢弃，类型错误或被 `validateInput` 拒绝时拒绝该次调用（对齐官方 2.1.300，Mods classic 路径同样适用）。
- `UserPromptSubmit` hook 在 skill 或自定义斜杠命令展开之前运行，拦截时命令正文的 `!` shell 命令不再执行；匹配值为空的事件只触发未设置 matcher 的 hook（对齐官方 2.1.275、2.1.299）。
- hook 输出中的 `<system-reminder>` 标签被转义（对齐官方 2.1.292）；settings 中未知事件、坏 matcher 或坏条目单独丢弃并警告，PreToolUse/PermissionRequest 的坏条目仍使整个文件不生效；形如 `{...}` 但不是合法 JSON 的 stdout 报告为 hook 错误。
- command 与 HTTP hook 新增 `onFailure`（`continue`/`block`）；同一事件的 prompt/agent hook 最多 12 个并发；PreCompact hook 可阻止压缩；Stop 与 SubagentStop 可返回 `additionalContext`。
- 新增 `PreModelSwitch`、`PostModelSwitch`、`DirectoryAdded`、`MessageDisplay` 事件（`MessageDisplay` 每个文本块只触发一次，与官方逐行刷新不同）；SessionStart 可返回 `sessionTitle` 与 `reloadSkills: true`；command hook 获得 `$CLAUDE_EFFORT` 与输入 `effort.level`；`--debug` 记录每个 command hook 的结果与耗时。

#### 子代理、Agent Teams 与 SubagentHandback

- Auto mode 下 Agent 工具启动的子代理通过新的 `SubagentHandback` 工具交回最终报告，只有该次调用的内容作为结果送达（对齐官方 2.1.303）；`SubagentHandback` 只能由分类器放行，block 时报告仍送达但附 `SECURITY WARNING`，报告以 `[Subagent hand-back]` 框架呈现并中和伪造标签；`CLAUDE_CODE_SENDMESSAGE_HANDBACK=0` 停用。
- 已在运行的子代理跟随主会话当前的权限模式（对齐官方）：Agent 调用显式 `mode` 与 workflow 阶段的 `permissionMode` 作为上限；子代理声明 `permissionMode: auto` 而自动模式不可用时沿用父会话模式。
- 安装了注册 `tool.check` 的 Mod 后，auto、dontAsk 与无法弹出提示的后台场景照常工作：Mod 只对其 filter 命中的工具生效，剩余的 ask 走当前模式处理；Mods `tool.check` 路径下 bypass 对受保护路径同样不再询问。
- 进程内 teammate 在 leader 处于 bypass、acceptEdits 或 auto 时改用 leader 的模式（含回合进行中），leader 在 default 或 plan 时 teammate 保留自己的模式；teams 面板发给 teammate 的模式切换请求经与 SDK 相同的闸门；一次性提示「Teammates keep their own permission mode」只在确实有 teammate 停在其他模式时显示。

#### 请求韧性与模型

- 新增无人值守重试模式 `CLAUDE_CODE_RETRY_WATCHDOG`（429/529 持续退避、其他瞬时错误默认重试 300 次、spend cap 类 429 立即失败），以及 `CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS`、`CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS`、`CLAUDE_CODE_OVERLOADED_RETRY_BASE_DELAY_MS`、`CLAUDE_CODE_OVERLOADED_RETRY_MAX_DELAY_MS`。
- OpenAI provider 的 408/409/429/5xx 请求错误改走统一重试策略；`usage_limit_reached`、`insufficient_quota` 与认证错误仍立即失败。
- 新增 settings `fallbackModel`（数组，最多 3 个）与 `--fallback-model` 逗号列表：主模型连续 529 时按链依次切换，下一轮用户输入回到主模型；新增 `ANTHROPIC_DEFAULT_MODEL`（优先级低于 `--model`、`ANTHROPIC_MODEL`、settings `model` 与组织默认模型）。
- 自定义 `ANTHROPIC_BASE_URL` 且无可用 Anthropic OAuth 时，fast mode 组织状态从缓存读取，不再把网关密钥送往 api.anthropic.com（#46）。

#### Monitor、/loop、记忆与压缩

- 新增 `Monitor` 工具（默认建置启用 `MONITOR_TOOL`）：后台运行监看命令，stdout 每行作为 `Monitor event` 通知唤醒模型，200ms 内合并、超长截断、速率抑制与持续洪泛自动停止；`timeout_ms` 默认 300000，交互模式最长 30 分钟、`-p` 最长 10 分钟；权限沿用 Bash 规则，`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS` 下不提供。
- 新增 `ScheduleWakeup` 工具：`/loop` 动态模式下由模型选择下次唤醒秒数（60–3600）、原因与重新送入的输入，`stop: true` 取消待触发的动态唤醒；`/loop 5m …` 仍走 `CronCreate`；两个工具在 OpenAI provider 下同样可用。
- 新增 `/recap`：立即生成一到两句会话回顾（支持 `-p`）；回顾复用主对话 fork；载入记忆文件时删除不可见字符并转义伪造的 harness 标签。
- 新增 `/autocompact [auto|<tokens>]` 与设置 `modelSettings.<model>.autoCompactWindow`（按模型保存自动压缩窗口）；自定义 Agent、插件 agents、`--agents` JSON 与 Mods `agent.register` 支持 `autoCompactWindow`（子代理窗口上限）与 `omitClaudeMd`；切换到更小上下文窗口的模型后由上一个模型先生成摘要。
- 远程 stream-json / SDK 会话的 `autocompact_state` 改为按当前模型即时解析窗口：`/autocompact` 写入的 `modelSettings.<model>.autoCompactWindow` 与会话中途的设置变更都会反映到 `effective_window`、`threshold` 和 `source`，与实际触发自动压缩的窗口一致；此前只读取启动时的顶层 `autoCompactWindow`（PR #89）。
- 新增设置 `worktree.baseRef`（`fresh`|`head`）；`EnterWorktree` 新增 `path` 参数进入已有 linked worktree，以 `path` 进入的 worktree 不会被清理删除。

#### 快捷键、Vim 与 GrowthBook 默认值

- GrowthBook 关闭时按官方 2.1.303 取已 GA 的默认值：`~/.claude/keybindings.json` 自定义快捷键、ToolSearch 延迟工具增量宣告、`/model` `/effort` `/fast` 中途立即生效、ECONNRESET/EPIPE 重试前关闭 keep-alive、精简系统提示词开场句等；`/keybindings`、`/doctor` 快捷键诊断与热重载对所有用户启用。
- 新增 `chat:sendNow`（`Ctrl+Enter`，或 `Ctrl+X` 后 `Ctrl+S`）中断当前回合并立即送出；`Ctrl+J` 默认绑定 `chat:newline`。
- Vim 模式新增 `%` 配对括号跳转，以及 VISUAL（`v`）与 VISUAL LINE（`V`）选区操作；footer 与 statusLine `vim.mode` 显示 `VISUAL` / `VISUAL LINE`。

#### Mods API

- 新增 `$.session.append` 与 `session.append` hook、`prompt.mention` hook、`$.ui.notify`、`$.session.identity()`、`$.tool.register` 的 `isDeferred`；`agent.spawn` 覆盖 workflow 脚本的 agent 与 Agent resume；`tool.check` 回执新增 `setting` 与 `decider: 'host'`；subagent 与 teammate 回合也触发 `turn.start`；`skill.prompt` 事件新增 `frontmatter`、`source`、`pluginName`、`path`。
- `$.http.fetch` 响应正文上限 4 MiB 并按官方处理重定向；`$.env.set` 改为返回 `{}` 或 `{ deny }`；`$.session.compact` 先报告 `DISABLE_COMPACT` 与正在运行的 turn；headless 无 surface 时 `$.ui.open` 回执 `isPlaced: false`。
- Mods `Text` 支持 `size`、`weight`、`mono`、`tabular`、`dir`，`Box` 间距接受 `xs`..`xl`，`Input` 支持 `rows` 多行输入。

#### 2026-10-23 之后：背景会话与 daemon

- 新增背景会话（默认构建启用 `BG_SESSIONS`、`DAEMON`）：`claude --bg <提示>` 或 `/background` 把会话交给按需启动的 daemon，`claude agents` 一屏查看等待、运行与完成的会话，`claude attach`、`claude logs`、`claude stop`/`/stop`、`claude rm`（同时清理 worktree）与 `claude daemon status|logs|stop [--any] [--keep-workers]`、`/daemon` 管理（#131、#135）。
- 背景 worker 运行在独立 PTY host 下；daemon 在最后一个 worker 结束后自动退出（此前 `claude stop` 后 daemon 一直把 worker 计为运行中）；socket 与信号处理兼容 macOS、Windows 命名管道与 Termux（#137）；agents 视图标题显示配置的 `uiName`。

#### 2026-10-23 之后：跨会话通信

- 空闲会话收到的跨会话消息以 peer 输入框架呈现（#109）；权限模式不一致被暂扣的消息弹出官方「Held message from another session」Deny/Deliver 对话框，发送方收到 `[Cross-session delivery notice]`（#110）。
- `SendMessage` 支持 `notify_when_idle` 与 `msg_id`，结果文本与官方一致；`ListAgents` 改为官方文本列表，列出本会话、子代理、teammate 与 peer（#111）。

#### 2026-10-23 之后：Dynamic Workflow

- Workflow 脚本 agent 与官方 2.1.303 对齐：经子代理系统提示与 provenance 框架下发、文本结果 NOTE、默认停滞超时与并发覆盖，`agent()` 的 `effort`、`disallowedTools`、`bashCommandClamp` 生效，同前缀 agent 错开启动，运行行显示官方「Large workflow」提示；运行记录按官方目录与 v2 journal key 保存。
- `/workflows` 与详情对话框可把动态 workflow 保存为命名 workflow；移除 `WorkflowTool` 动作工具，已保存的 workflow 通过 `Workflow({ name, args })` 运行；新增内置 `workflow-authoring` skill 与官方精简版 Workflow 工具提示。

#### 2026-10-23 之后：斜杠命令与界面

- 新增 `/skill-doctor`（列出加载了但从未使用、占用上下文的 skill，含 7 天 token 列）与 `/focus`（每轮只显示提示、一行摘要与回复），对齐官方 2.1.303。
- 回合进行中 `/permissions`、`/skills`、`/tasks`、`/stats`、`/help`、`/theme`、`/config`、`/add-dir` 等立即打开；`/usage` 对 API key 与网关用户开放，`/cost` 并入 `/usage`，`-p "/usage"`（及 `/cost`、`/stats`）输出文本；`/diff` 仅在全屏下立即打开。
- `/skills` 可在 on / 仅名称 / 仅用户调用 / off 间切换并写入 `skillOverrides`；重试从第一次起在 spinner 行倒计时；排队消息显示 send-now 提示；MCP 批准对话框文案与默认焦点对齐官方；`!` 输入原样保留在 transcript。
- 修复：全屏下 Terminal/Monitor 详情对话框重叠、Monitor 事件行显示第一行输出、`/keybindings` 模板的 `Scroll` 上下文报错、effort 变化时 footer 提示不更新、非全屏退出时 resume 提示与最后一帧重叠、`.mcp.json` 中被跳过的条目导致有效 server 不再询问批准。

#### 2026-10-23 之后：记忆与提示词

- 新增 `memory.sqlite.enabled`（及 `memory.sqlite.scopes`）：不再每次请求注入 MEMORY.md，改用 SQLite FTS5 索引与新 `SearchMemory` 工具检索记忆文件与过往 transcript，每条用户提示自动附上最相关的 5 个记忆文件；新增 `/setup-memory-db` 与 `/memory` 中的索引重建（#145）。
- 新增 `memory.extraction`（`sessionEnd` 默认 / `everyTurns` / `off`）：后台记忆抽取默认改为会话结束（退出、`/clear`、`/resume` 或 `-p` 结束）时执行一次（#146）。
- auto memory 段落与 Read/Edit/Write/WebFetch/WebSearch 等工具描述改为官方 2.1.303 精简版；自定义 `ANTHROPIC_BASE_URL` 且未设置 `ENABLE_TOOL_SEARCH` 时保留 tool search（不送 beta header，以文本宣告已发现工具），不再把全部延迟工具描述内联（#139、#140、#142）。

#### 2026-10-23 之后：Bash 沙箱

- `@anthropic-ai/sandbox-runtime` 升级到官方 2.1.303 同版本 0.0.80，新增 `sandbox.credentials`、`network.deniedDomains`、`strictAllowlist`、`tlsTerminate`、`filesystem.disabled` 等设置；仓库设置不能放宽沙箱，相关键只从用户、托管或 `--settings` 读取（#167）。
- `dangerouslyDisableSandbox` 的命令离开沙箱前询问，只有显式 allow 规则可免询问；`!` 命令在 strict 模式下也在沙箱外运行；沙箱内 `TMPDIR` 为每用户 `/tmp/claude-{uid}`；`Monitor` 命令不套用沙箱自动放行；linked worktree 只开放主仓库 `.git` 写入且 hooks/config 只读；托管设置忽略的条目在 `/status` 与 `/doctor` 中提示（#155、#161、#163、#167）。

#### 2026-10-23 之后：Agent SDK 与 VS Code 插件

- 回应官方 VS Code 插件 2.1.303 自绘界面所需的 26 个控制请求（`get_status`、`get_usage`、`get_memory_dialog`、`get_hooks_listing`、`background_tasks` 等），插件对话框不再报 `Unsupported control request subtype`（#158）。
- 新增 `--session-mirror`、`--resume-drops-turn`、`--managed-settings`、`--project-config-root`；`--tools` 拒绝列表外的全部基础工具；背景子代理消息带 `parent_tool_use_id` 串流，`task_*` 事件带 `run_id`、`spawn_depth`，背景 agent 运行时先保留 result、在 `task_notification` 之后送出；`stop_task` 对未知或已结束的任务回报成功（#88）。
- ChatGPT 登录（`CLAUDE_CODE_USE_OPENAI=1` 且使用 `~/.codex/auth.json` 的 ChatGPT 凭据）时，`initialize` 的 `account` 和 `claude auth status --json` 回报 ChatGPT 邮箱、账号名和方案（`authMethod` 为 `chatgpt`），且不带 `apiProvider`；VS Code 插件把任何非 `firstParty` 的 `apiProvider` 视为第三方，会隐藏账号、方案以及 5 小时和 7 天用量条。OpenAI API key 模式仍回报 `apiProvider: "openai"`（#183）。

#### 已知缺口

- Bash deny 规则命中时的拒绝消息仍沿用旧的「was blocked … allowed working directories」文案（官方为 `Permission to use Bash with command … has been denied.`）；PowerShell 的路径询问文案未改。
- teammate inbox 中的 `mode_set_request`/`team_permission_update` 仍会套用（官方直接丢弃）；官方 tmux pane teammate 对照未做。
- `/auto-mode-setup` 为 prompt skill，没有官方的非互动参数与 recon 流程；Auto mode 分页没有内置规则停用开关与 environment 文件编辑；Windows/UNC 路径规则只有单元测试。
- `MessageDisplay` hook 不做官方的逐行刷新；启动与插件安全的若干官方对齐项由用户决定暂缓。

### 测试覆盖

- 每个 PR 在其 worktree 上重建 `make build` 产物，以 `-p` 与 tmux 配合脚本化假 Messages API 跑案例，并与官方 2.1.303 binary 同条件对照；验收报告在 `research/acceptance/accept-*.md`，证据在 `research/probe/`（项目共享目录）。
- 权限规则：`src/tools/BashTool/bashPermissionHardening.test.ts`、`shouldUseSandbox.test.ts`、`src/utils/permissions/permissions.test.ts`、`permissions.mcpRules.test.ts`、`permissions.planMode.test.ts`、`filesystem.parity.test.ts`、`filesystem.pathRules.test.ts`、`filesystem.protectedFiles.test.ts`、`permissions.managedOnly.test.ts`、`permissionsLoader.localTracked.test.ts`、`src/tools/WebFetchTool/WebFetchTool.permissions.test.ts`、`src/services/mcp/headersHelper.test.ts`、`projectApproval.trust.test.ts`。
- 权限模式与自动模式：`permissions.autoModeSafety.test.ts`、`yoloClassifier.officialPrompt.test.ts`（含 `fixtures/autoModeDefaults303.json`）、`yoloClassifier.severity.test.ts`、`autoModeStash.test.ts`、`permissions.staleClassifier.test.ts`、`permissions.approveForMe.test.ts`、`approveForMe.test.ts`、`permissions.bypassSafety.test.ts`、`permissionSetup.test.ts`、`permissionSetup.resume.test.ts`、`permissionControl.test.ts`、`src/utils/settings/applySettingsChange.autoMode.test.ts`、`src/hooks/toolPermission/permissionModeUpdates.test.ts`、`permissionLogging.test.ts`、`handlers/recheck.test.ts`、`src/cli/structuredIO.recheck.test.ts`、`src/utils/conversationRecovery.permissionMode.test.ts`、`src/components/permissions/rules/AutoModeTab.test.ts`、`src/skills/bundled/autoModeSetup.test.ts`、`src/commands/yolo/yolo.test.ts`、`src/tools/TerminalTool/TerminalTool.test.ts`、`src/utils/safeMode.test.ts`、`src/cli/print.permissionPrompts.test.ts`、`print.permissionRequestHooks.test.ts`。
- Hooks：`src/services/tools/hookUpdatedInput.test.ts`、`toolHooks.test.ts`、`toolExecution.test.ts`、`src/utils/hooks.matcher.test.ts`、`hooks.sourceScope.test.ts`、`hooks.schemas.test.ts`、`hooks/hooksConfigManager.test.ts`、`messages.hookReminderEscape.test.ts`、`settings/hooksResilience.test.ts`、`processUserInput/processUserInput.mods.test.ts`、`src/services/compact/compactApiError.test.ts`、`src/utils/sessionStart.test.ts`。
- 子代理与 Teams：`src/tools/SubagentHandbackTool`、`src/tools/AgentTool/runAgent.handback.test.ts`、`permissions.subagentHandback.test.ts`、`src/utils/subagentHandback.test.ts`、`AgentTool/permissionMode.autoMode.test.ts`、`runAgent.subagentStop.test.ts`、`resumeAgent.permissionMode.test.ts`、`agentToolUtils.mcpDisallowed.test.ts`、`src/tools/WorkflowTool/runWorkflow.test.ts`、`src/utils/agentSwarmsEnabled.test.ts`、`src/utils/swarm/inProcessRunner.permissionMode.test.ts`、`teamHelpers.test.ts`。
- 设置与遥测：`src/utils/managedEnv.test.ts`、`managedEnv.launchEnv.test.ts`、`src/tools/SkillTool/managedRulesOnly.test.ts`、`src/commands/feedback/index.test.ts`、`src/services/api/metricsOptOut.test.ts`、`src/utils/fastMode.gateway.test.ts`。
- 请求韧性与模型：`src/services/api/withRetry.test.ts`、`claude-stream-watchdog.test.ts`、`claude-model-contract.test.ts`、`src/utils/model/model.test.ts`。
- Monitor、记忆、压缩与界面：`src/tools/MonitorTool`、`src/tools/ScheduleWakeupTool`、`src/skills/bundled/loop.test.ts`、`src/memdir/neutralizeMemoryContent.test.ts`、`extractMode.test.ts`、`src/services/awaySummary.test.ts`、`src/commands/autocompact/autocompact.test.ts`、`src/services/compact/autoCompact.contextWindow.test.ts`、`sessionCompact.mods.test.ts`、`src/tools/AgentTool/loadAgentsDir.agentFields.test.ts`、`src/utils/worktree.baseRef.test.ts`、`src/tools/EnterWorktreeTool/EnterWorktreeTool.test.ts`、`src/services/analytics/growthbook.cached.test.ts`、`src/keybindings`、`src/components/PromptInput/PromptInput.sendNow.test.tsx`、`PromptInput.cycleModeError.test.tsx`、`src/screens/REPL.submit.test.ts`、`src/hooks/useVimInput.test.tsx`。
- 2026-10-23 后续：`src/tools/BashTool/bashPermissionHardening.test.ts`（两种解析模式：`Bash(touch:*)`、`Bash(touch tl-x)` 与管道形式放行 `touch tl-x`；无规则时询问且为工作目录内文案；工作目录外与混合路径仍询问；安全检查、`cd` 复合、`cp -f`、Edit deny 不被覆盖；输出重导向文案，修复前失败）；`src/utils/agentSwarmsEnabled.test.ts`（未设置时关闭、`1`/`true` 启用、`0` 关闭、`--agent-teams` 强制启用）；`src/services/compact/autoCompact.contextWindow.test.ts` 与 `src/cli/print.streamState.test.ts`（按模型窗口后 `autocompact_state` 的窗口、阈值与 `source: "settings"` 与引擎一致，修复前失败）。
- Mods：`bun test src/services/mods`（`sessionAppend`、`promptMention`、`toolCheckReceipt303`、`uiNotify`、`sessionIdentity`、`declarationsOfficial303` 等）、`src/components/ModsPane.test.tsx`、`make check-mods-control-types`。
- ChatGPT 账号：`src/utils/openai-auth-env.test.ts` 覆盖 `getChatGPTAccountInformation` 在 ChatGPT 登录、非 OpenAI 模式和 API key 优先三种情况下的结果（修复前失败）。
- 2026-10-23 之后的测试覆盖见各 PR 与 `docs/features/` 中的终端验收截图；发版前在 `dev` 修复了 `tsc` 与 `lint` 的 7 个错误（`hostControlRequests.ts` hooks 元数据类型、`SearchMemoryTool` 渲染与测试、`usageNonInteractive.test.ts` 命令类型收窄），并以重建的 binary 跑过 SIGINT SessionEnd、`CI=true` 无凭证 `-p` 与 team shutdown 三项回归。
- 各分支均通过 `tsc`、`make build` 与 `bun run check:changelog`；`bun scripts/build.test.mjs` 覆盖默认 feature 集合包含 `MONITOR_TOOL`、`EXTRACT_MEMORIES` 与 `AWAY_SUMMARY`。逐条目的测试清单见详细记录。

## 2026-10-24 - ChatGPT 登录：Codex 客户端版本跟进最新 Codex CLI

### 变更内容

- ChatGPT 登录下请求 `chatgpt.com/backend-api/codex` 时，`client_version` 改为 Codex CLI 版本 `0.164.0`，不再误送 Claude Code 自身版本号；`/responses`、`/models` 与 `claude ssh` 代理同时带上 `version: 0.164.0` header，与 Codex CLI 0.164.0 一致（#168）。
- Codex 版本集中为 `src/services/openai-oauth/client.ts` 的 `OPENAI_CODEX_CLIENT_VERSION`，之后跟进 Codex 版本只需改这一处。

### 测试覆盖

- `src/services/api/openai-compat.test.ts`、`src/utils/model/openaiModelOptions.test.ts`、`src/services/api/bootstrap-openai.test.ts`：断言 ChatGPT 请求的 `version` header 与 `client_version` 参数。

## 2026-10-24 - Dynamic Workflow：撞到 claude.ai 用量上限时暂停等待重置

### 变更内容

- 与官方 2.1.303 一致：claude.ai 订阅用户的 workflow Agent 因用量上限（带配额头的 429）停止时，工作流暂停到重置时间后 30–90 秒，再以 `<label> (after usage limit)` 重跑等待中的 Agent；同一时间只有一个等待，期间新 Agent 不会启动；重置超过 24 小时或本次运行已等过 2 次时直接失败并写明原因（#127）。
- 新增设置 `autoContinueAtUsageLimit`（默认开启）；关闭后撞到用量上限的 Agent 直接失败，等待中关闭则这些 Agent 不再重跑。带配额信息的用量上限错误不再做无意义的立即自动重试。
- 等待期间后台任务列表显示 `Paused · usage limit resets at <time>`，输入框下方的工作流行显示为 paused 并带重置时间。

### 测试覆盖

- `src/tools/WorkflowTool/workflowUsageLimitWait.test.ts`：官方常数、日志文字、多个 Agent 加入同一等待、过期重置上限、过远重置、设置关闭撤销与中止。
- `src/tools/WorkflowTool/workflowScriptRuntime.test.ts`：等待后以 `(after usage limit)` 重跑并完成；不能等待时只调用一次并在 `<failures>` 报告。
- `src/services/api/errors-quota-limits.test.ts`、`src/components/CoordinatorAgentStatus.test.ts`、`src/utils/settings/compactSettings.test.ts`、`src/tools/WorkflowTool/workerBackgroundLifecycle.test.ts`（背景子 Agent 失败时保留配额信息）。

## 2026-10-24 - VS Code 插件：支持 /memory、/skills、/hooks、/permissions、/diff 与背景任务控制请求

### 变更内容

- 新增控制请求 `get_memory_dialog`、`get_skills_dialog`、`get_hooks_listing`、`list_permission_rules`、`get_workspace_diff`、`get_task_output`、`background_tasks`（含 `tool_use_id` 单个任务）、`message_rated`、`submit_feedback`，VS Code 插件的对应对话框不再报 `Unsupported control request subtype`（#158）。
- `get_task_output` 在任务结束、已从会话状态移除后，仍可按 shell 任务 id 读取输出末尾 8 KiB。
- `submit_feedback` 回报 `unavailable_reason`，不从宿主上传反馈。

### 测试覆盖

- `src/cli/print.sdkControlRequests.test.ts` 新增：上述请求的成功与拒绝路径（未知任务、已结束任务、错误的评分参数）。

## 2026-10-24 - VS Code 插件：支持 /status、/usage 等宿主控制请求

### 变更内容

- 新增 VS Code 插件（2.1.303）自绘界面所需的控制请求：`get_status`、`get_usage`、`get_session_cost`、`list_models`、`get_binary_version`、`file_suggestions`、`get_plan`、`export_conversation`、`rename_session`、`set_prompt_suggestions_paused`。此前插件的 /status 等界面报 `Unsupported control request subtype`（#158）。
- `get_usage` 在 ChatGPT 登录的 OpenAI 模式下按窗口长度回报 5 小时与 7 天额度，并把各额度行列在 `model_scoped`；API key 与第三方 provider 回报 `rate_limits_available: false`。
- `initialize` 与 `list_models` 的模型项新增 `resolvedModel`。

### 测试覆盖

- `src/cli/print.sdkControlRequests.test.ts` 新增：上述请求均返回成功且格式与官方一致（status 行均为纯文本、cost 去除 ANSI、`rename_session` 拒绝已切换的 session_id）；ChatGPT 额度窗口映射。

## 2026-10-24 - VS Code 插件 / Agent SDK：支持 --thinking-display，mcp_status 列出 SDK MCP 服务器

### 变更内容

- 新增隐藏参数 `--thinking-display <summarized|omitted|highlights>`，与官方 2.1.303 一致写入 API 的 `thinking.display`。此前 SDK 设置 `thinking.display` 时 CLI 报 `unknown option` 并以 code 1 退出，VS Code 插件面板无法启动会话（#152）。
- `mcp_status` 在回应前先完成 SDK MCP 服务器连接，`initialize` 之后、首轮开始前或握手进行中查询时不再返回空列表；并发的 SDK MCP 更新合并为同一次连接，避免重复握手（#152）。

### 测试覆盖

- `src/services/api/claude-model-contract.test.ts` 新增：显式 thinking display 出现在实际请求的 `thinking` 字段，未设置时不出现。
- `src/cli/print.mcpControl.test.ts` 新增：`initialize` 后立即连续两次 `mcp_status` 都返回已连接的 SDK 服务器，且只建立一次连接。

## 2026-10-23 - 内建 Mods 扫描结果缓存：第一轮不再重新扫描 agents-md

### 变更内容

- 官方内建 Mods 位于每次启动都经过 digest 校验的只读缓存树，其 `loadModDeclaration` 扫描结果（agents-md 50 个模块，约 170–190 ms，且阻塞第一个 API 请求）现缓存到 `<cache>/<digest>.declarations/<key>.json`，key 含 CLI 版本、插件路径、入口、options 与 tier；缓存树之外的 Mod 仍每次扫描。
- SDK 单轮 `-p` 启动从约 0.6 s 降到约 0.37–0.42 s（首次启动写缓存约 0.55 s；官方 2.1.303 约 0.5 s）。AGENTS.md 仍在第一轮请求中生效（缓存命中与未命中均已验证）。

### 测试覆盖

- `src/plugins/builtinMods.test.ts` 新增：官方内建树的扫描写入缓存并在源文件移除后仍返回相同声明、不同 options 走独立 key；缓存树之外的 Mod 每次重新扫描且不写缓存。

## 2026-10-23 - 无头启动：跳过默认关闭的沙箱依赖探测并并行校验内建 Mods 缓存

### 变更内容

- `isSandboxingEnabled()` 先读取 `sandbox.enabled`，默认关闭时不再执行会 spawn 子进程的依赖探测（`-p` / SDK 每轮启动约 95 ms）。开启沙箱时的判定顺序与结果不变。
- 内建 Mods 缓存树的完整性校验 `treeDigest` 改为并行读取、按序哈希，digest 值不变，现有 `.complete` 继续有效；约 850 个文件的校验从约 70 ms 降到约 11 ms。
- 合计 SDK 单轮 `-p` 启动从约 0.77 s 降到约 0.6 s（官方 2.1.303 约 0.5 s，剩余差距见 issue #92）。

### 测试覆盖

- `src/plugins/builtinMods.test.ts` 既有用例覆盖缓存复用、损坏树恢复与被修改树的重建，digest 兼容性由 `.complete` 比对用例保证。
- `src/cli/print.sdkSystemPrompt.test.ts`、`src/cli/print.sdkControlRequests.test.ts` 覆盖无头启动路径。

## 2026-10-23 - Agent SDK 0.3 兼容与二进制启动加速

### 变更内容

- 兼容 TypeScript Agent SDK 0.3.x 在 `initialize` 中以 `string[]` 发送的 `systemPrompt`：未设置时（SDK 发送 `[""]`）恢复为 SDK 的最小系统提示，不再发送完整的 Claude Code 提示；自定义 `systemPrompt`（字符串或数组，数组各段以空行拼接并去掉 `SYSTEM_PROMPT_DYNAMIC_BOUNDARY`）与 `agent` 主线程提示重新生效；`getContextUsage()` 不再报 `e.match is not a function`。
- 新增 SDK 控制请求 `reload_skills`、`reload_output_styles`、`read_file`（与 Read 工具相同的读取权限判定，默认上限 1 MB，支持 base64）、`update_settings`（与官方相同的白名单：`localSettings` 只接受 `outputStyle`，`userSettings` 只接受 `effortLevel` 且不写入 `max`，未启用的 setting source 与远程传输会拒绝）、`mcp_read_resource`（只读取本进程连接的 MCP 服务器的 `ui://` 资源）。
- 二进制打包改用 `bun build --compile --bytecode`，启动时不再解析约 35 MB 的 JS：`--version` 约 550 ms 降到约 65 ms，SDK 单轮 `-p` 约 1.6 s 降到约 0.75 s。

### 测试覆盖

- 新增 `src/cli/print.sdkSystemPrompt.test.ts`，覆盖 `[""]` 保持最小提示且 `get_context_usage` 正常回应、数组拼接并去掉缓存边界、字符串照旧生效。
- 新增 `src/cli/print.sdkControlRequests.test.ts`，覆盖 `reload_skills`、`reload_output_styles` 的回应，`read_file` 的权限拒绝、截断与 base64，`update_settings` 的白名单与写入内容，`mcp_read_resource` 的 scheme 与服务器检查。

## 2026-10-23 - Direct Connect：server 实现、cc:// 解析修复与默认构建启用

### 变更内容

- 默认构建启用 Direct Connect：`claude server --port <port> --auth-token <token>` 启动 session server，`claude cc://<host>:<port>/<token>` 连接（交互式 TUI 或 `-p` headless），无需再设置 `CLAUDE_CODE_RECOVER_FEATURES=DIRECT_CONNECT`。
- `claude server` 原先只是不监听端口的空壳，现在用 Bun.serve 提供 `POST /sessions`、`GET /sessions/:id/ws` 与 `DELETE /sessions/:id`：每个请求校验 Bearer token，每个 session 在请求的 `cwd`（不存在时退回 `--workspace`）启动 `claude -p` stream-json child，工具权限请求转给 client 处理；`--idle-timeout`、`--max-sessions` 生效，banner 打印可直接使用的 `cc://` URL，运行期间写 `~/.claude/server.lock`。
- `claude server` 默认绑定地址由 `0.0.0.0` 改为 `127.0.0.1`；需要远程访问时显式传 `--host`，banner 会提示明文 HTTP 风险。
- `cc://host:port/<token>` 按官方格式解析为 `http://host:port` 与路径 token（此前未带 `?serverUrl=` 时请求原样发往 `cc://` 地址，必然失败）；`?serverUrl=` 可改写 HTTP 基址，`cc+unix://` 与格式错误的 URL 直接报错且不回显 token。
- 创建 session 的请求体改为官方字段 `cwd`、`permission_mode`、`session_key`（`--dangerously-skip-permissions` 映射为 `bypassPermissions`），失败时错误信息附带 server 返回的 response body。
- `claude server` 在终端里按 Ctrl+C 原先停不下来：启动期的 early-input 捕获把 stdin 置为 raw mode（ISIG 关闭），Ctrl+C 变成无人读取的字节而非 SIGINT；server 命令现在先停止捕获并恢复 cooked mode，Ctrl+C 走 `gracefulShutdown`（结束 child、删 lock，退出码 0）。
- client 校验 server 消息的 `StdoutMessageSchema` 原先不接受 CLI 实际发出的 `apiKeySource` 值（如 `ANTHROPIC_API_KEY`、`none`），导致 `system` init 消息被整条丢弃；`ApiKeySourceSchema` 现接受 `utils/auth.ts` 的 `ApiKeySource` 值。
- `claude cc://… -p` 原先什么都不做，现在发送 prompt、按 `--output-format` 输出 text/json/stream-json、收到 `result` 后按 `is_error` 设定退出码；未加 `--dangerously-skip-permissions` 时拒绝所有工具权限请求。

### 测试覆盖

- `bun test src/server/parseConnectUrl.test.ts`：官方格式、IPv6、percent-encoding、`?serverUrl=` 覆写、`?token=` 兜底、`cc+unix://` 与错误输入（不回显 token）。
- `bun test src/server/directConnect.e2e.test.ts`：用 Bun.serve 假 server 验证 `POST /sessions` 载荷与 Bearer token、错误附 response body、WebSocket 上 assistant/`can_use_tool`/result 收发与 client 回送 user、`control_response`、interrupt，以及 headless 的 text/stream-json 输出、权限允许/拒绝与断线退出码。
- `bun test src/server/server.test.ts`：真实 `startServer` + `SessionManager`（脚本化 child）验证 token 校验、请求体校验、`can_use_tool` 往返、`permission_mode` 透传、`session_key` 复用、`--workspace` 回退、`--max-sessions`、单 client attach、DELETE 与 idle timeout，并确认日志不含 token。
- `make build && CLAUDE_DIRECT_CONNECT_BINARY=$PWD/built-claude bun test src/server/directConnect.binary.test.ts`：编译后的 binary 运行 `claude server` 对接脚本化 Messages API，`claude cc://… -p` 验证权限拒绝/允许、stream-json、错误 token、lockfile、SIGTERM 退出，以及通过 `script` 分配 pty 后 Ctrl+C 能停掉 server 并删 lock；未设置该变量时跳过。
- `bun scripts/build.test.mjs` 断言默认 feature 集包含 `DIRECT_CONNECT`；`bun test src/server/directConnectManager.test.ts` 新增 CLI 实际发出的 `system` init 消息必须转发到 `onMessage`，其余用例保持通过。

## 2026-10-20 - v2.1.292 - 自动模式、Workflow、MCP 与插件生命周期对齐及 Linux 发布门禁

### 版本状态

- 发布版本：`v2.1.292`。`release-validation` 四路发布门禁在 `97ed301` 上通过（详见下方测试覆盖），其后有记录门禁结果与发布状态的文档提交；首次推送 tag 后 release workflow 的 Node 构建产物启动失败；修复后第二次运行仅 Windows 在 `--help` 失败（CRLF 检出改变了哈希固定的 Mods 声明资产）。第三次运行四个平台构建与 release 产物上传均通过，npm 发布因 `NPM_TOKEN` 被拒（401）失败，改为 npm trusted publishing（OIDC）。修复后均复跑相关测试与 release-check，并将 tag 移到最终修复提交。版本号 `2.1.292` 与本 fork 跟踪的官方基线一致，`Makefile VERSION` 与 README 发布版本同步为 `2.1.292`，`package.json` 保持 `0.0.0-dev`。
- 汇总 `v2.1.219` 之后至本版本 tag 的变更：原 `v2.1.280` 候选从未打 tag，其 2026-09-30 至 2026-10-13 的内容并入本条目；新增 2026-10-14 至 2026-10-17 的直接提交、PR #5、#6、#8、#10、#11、#13、#14、#15，以及 `release/v2.1.292` 上的发布准备修复。同一范围内下方 2026-09-15、2026-09-18、2026-09-19 三个未归版本条目保持原样，也属于本版本。

### 关联提交

- PR 合并提交：`6d96b73`（#5）、`b369eb8`（#6）生命周期审查；`5560c3d`（#8）MCP 准入与 Agent 权限模式；`7166e74`（#10）插件生命周期；`34d1599`（#13）MCP 完整性；`fd11faf`（#11）、`6a1cdbc`（#14）、`cf50f5c`（#15）Esonhugh-Marketplace。逐 PR 提交与直接提交见[v2.1.292 详细记录](docs/archive/implementation-records/changelogs/2026-10-18-v2.1.292-details.md)。
- 2026-10-14 至 2026-10-17 直接提交 `cbb28b0`..`fecf45f`（自动模式、模型目录、Workflow 语义、Channels、teammate mailbox、Mods Pane 交互、用量面板），列表同见上述详细记录。
- 原 `v2.1.280` 阶段的 Mods 分组包含 `e3e0c8f`、`338d488`、`8ff3c3f`、`b325dd2`、`8a94a5a`、`3a4929d`、`d757015`、`5acd2a3`、`6f8d8da`、`e3b2ff1`、`0bb0e00`、`8059f4a`；邻近夹具修复与剩余测试覆盖分别提交。
- 2026-09-30 至 2026-10-07 的逐批提交与验证细节见[v2.1.280 阶段历史记录](docs/archive/implementation-records/changelogs/2026-10-07-v2.1.280-details.md)。

### 变更内容

#### 需要用户处理的行为变化

- 插件选项与插件 MCP 的 `${user_config.*}` 值（`pluginConfigs`）只从用户设置、`--settings` 和托管设置读取；仓库 `.claude/settings.json` 中的 `pluginConfigs` 不再生效，需要时移到 `~/.claude/settings.json`。保存插件选项只写该插件条目，不再把合并后的 project/local 键（hooks、permissions、env）复制进用户设置。
- 安装插件时按 manifest/marketplace 的 `defaultEnabled` 写入依赖闭包内各插件的启用状态：`defaultEnabled: false` 的插件安装后为禁用（已启用的依赖方需要它时除外），需要时用 `/plugin enable` 启用；内联插件没有显式设置时也遵循该字段。
- Agent 声明的 `permissionMode` 对齐官方 2.1.292：父会话为 `bypassPermissions`、`acceptEdits` 或 `auto` 时不生效，声明 `bypassPermissions` 不再提升普通会话的权限；`bubble` 保留 plan/dontAsk 父会话的模式。spawn、runAgent 回退与 resume 共用这一规则，恢复的 Agent 模式同样钳制到父会话当前模式。
- 存在企业 MCP 配置时跳过 Agent frontmatter 中的 MCP 服务器；其余情况遵循 `allowedMcpServers`/`deniedMcpServers` 与项目禁用，并拒绝保留名称及仅宿主可用的传输（sdk、IDE、claude.ai 代理）。
- `CLAUDE_CODE_REMOTE` 改为真值判定，`0` 不再视为远程会话；`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` 与 `DISABLE_TELEMETRY` 仍按变量是否存在判定（与官方及 `v2.1.219` 一致）。
- Esonhugh-Marketplace 只在 `enabledPlugins` 引用它时声明（同官方 `claude-plugins-official` 的 fallback 声明方式），首次安装由交互式启动检查负责；删除后不会在下次启动被重新克隆，`CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL` 与启动检查的重试退避恢复生效，离线启动不再每次安装失败。
- Esonhugh-Marketplace 自动安装状态改存 `~/.claude.json` 的 `esonhughMarketplaceAutoInstall*`，不再与官方 CLI 共用 `officialMarketplaceAutoInstall*`，两边不再互相跳过安装；升级后启动检查会按新键重新执行一次。
- project/local 设置中的 `defaultMode: "auto"` 被忽略，只有 policy、用户和 flag 设置可授予自动模式；其他权限模式仍按设置层级生效。
- Workflow 对齐官方 2.1.292 默认开启（Pro 计划除外），不再需要 `enableWorkflows: true`；可用 `disableWorkflows`、`CLAUDE_CODE_DISABLE_WORKFLOWS` 或 `CLAUDE_CODE_WORKFLOWS=0` 关闭，README 的 Workflow 章节列出全部方式。

#### MCP

- 按名称查找 MCP 配置时应用会话准入规则（企业独占、仅插件锁定、`.mcp.json` 批准、`allowedMcpServers`/`deniedMcpServers`）：`claude mcp get` 对待批准、已拒绝或已禁用的服务器显示状态而不启动；Agent 按名引用与 print 模式 reconnect/auth 不再连接未批准服务器；`mcp remove` 仍可清理已保存凭据。
- `claude mcp get` 对省略 `type` 的 stdio 服务器显示 Type/Command/Args；未写 `type` 的 stdio 服务器退出时同样执行 SIGINT/SIGTERM/SIGKILL 回收，CLI 退出后不再残留子进程。
- `tools/list`、`resources/list`、`prompts/list` 跟随 `nextCursor` 最多读取 20 页；配置接受 `type: "streamable-http"` 并按 http 处理。
- `claude mcp serve` 不再声明 outputSchema，按输入 schema 校验参数，客户端取消时中止工具；`/mcp enable X`、`/mcp disable X` 对已处于目标状态的服务器提示 already enabled/disabled，不再反向切换。
- MCP 配置文件按服务器逐项校验：无效条目带原因（`invalid_config`、`unknown_type`、`url_missing_type`）跳过，不再丢弃整个文件；`--mcp-config` 输出跳过警告，`claude mcp list` 显示被跳过的条目。
- 服务器配置支持 `timeout`（单服务器工具超时，不小于 1000ms，优先于 `MCP_TOOL_TIMEOUT`）、服务器级 `alwaysLoad`、`oauth.scopes`（在 OAuth 流程中请求）与 `bareElicitationCapability`。
- 新增 `claude mcp login <name>`（支持 `--no-browser`）与 `claude mcp logout <name>`，用于 HTTP/SSE 服务器并复用 `/mcp` 的 OAuth 流程；claude.ai connector 仍提示到 `/mcp` 处理。
- `claude mcp list` 显示待批准和已禁用的项目服务器且不连接它们；`/mcp reconnect all` 重连失败及需要认证的服务器；`-p` 模式下 `/mcp` 输出状态摘要，控制操作与官方一样仅限交互模式。
- Agent frontmatter 服务器使用 `agent` scope，与父会话 `--mcp-config` 配置相同的内联服务器不再共用并关闭父会话连接；并发 Agent 共用的内联连接改由最后结束的 Agent 关闭。
- print 模式 `mcp_reconnect`、`mcp_toggle` 使用会话当前配置（来自设置文件的服务器除外），不再重复创建 client 和工具；`mcp_set_servers` 与 reconcile 按规范化前缀移除工具，名称含 `.` 或空格的服务器不再遗留工具。
- 工具结果对齐官方 2.1.292：带 `structuredContent` 的结果保留图片和资源块，并在末尾追加 JSON 文本；`isError` 合并全部文本块与资源链接；资源工具在任一已连接服务器支持资源时只保留一份，重连后不再累积。
- 客户端能力对齐官方 2.1.292：roots 包含附加工作目录并在目录变化时发送 `notifications/roots/list_changed`；声明 URL 模式 elicitation（主机名黑名单或 `bareElicitationCapability` 时为 `{}`，拒绝该字段的 Java SDK 服务器以 `{}` 重连一次）。
- http 服务器的 initialize 收到非 JSON-RPC 的 4xx（401/403/429 除外）时回退旧 HTTP+SSE 传输；调用仍在连接中的服务器的工具时最多等待 min(连接超时, 10s)，不再立即报 "No such tool"。
- 手动重连先解除旧 client 的 onclose，不再与自动重连并行而泄漏连接；被禁用、切换或配置变更取代的自动重连丢弃结果并关闭该连接，不覆盖较新的状态。

#### 插件与 Marketplace

- 新增 `--plugin-url <url>`（可重复，按空白拆分，同官方）为本次会话加载插件 ZIP：仅 http/https，30 秒超时，声明与实际大小上限 256 MiB，先写 `.part` 再改名进 0700 会话缓存，重新下载失败时复用上次归档，日志只记录 URL 的 origin 和 path；遵循 `NO_PROXY`，`disableSideloadFlags` 拒绝该参数，受限策略与 `--plugin-dir` 一样丢弃 URL 插件。
- 插件加载按 local > project > user > managed 选择与当前会话相关的安装记录，不再采用共享 `installed_plugins.json` 中其他项目的过期项目级记录；project/local 安装（含启动时选择的安装）记录会话原始 cwd，`cd` 后安装的插件可以正常卸载。
- `/reload-plugins` 先写 AppState 再让 Mods 重新投影运行时注册的 Agent，不再覆盖它们；禁用最后一个提供设置的插件时重置设置缓存；后台 marketplace 安装后运行完整加载器，新声明的 github/url 插件无需重启即可缓存；重载计数不含内置插件。
- Marketplace 重新克隆先写入临时目录，成功后才替换，离线或远端不可达时保留现有克隆；`known_marketplaces.json` 在跨进程锁下合并写入，并发 autoupdate/add/remove 不再丢失或复活条目。
- 已是最新版本的插件更新不再重建版本目录，同版本跨 scope 安装复用已有目录；自动更新按 marketplace 原始名称刷新，含大写字母的名称（包括 Esonhugh-Marketplace）恢复刷新，失败次数计入统计。
- 已注册 directory marketplace 的插件与官方一样原地读取源目录（`installed_plugins.json` 版本不随之前进）；源目录被删除时报告官方文案 `Plugin directory not found at path: …`，不再显示原始 ENOENT。
- LSP 配置接受官方 `requestTimeout`（默认 60 秒，按请求生效）与 `diagnostics`（为 false 时忽略 publishDiagnostics），使用这些字段的插件不再被 schema 拒绝。
- Esonhugh-Marketplace 插件的 hook 遥测按官方 marketplace 计数（名称比较改为大小写无关）；启动安装提示改为显示 Esonhugh-Marketplace，不再写作 "Anthropic marketplace"。

#### Agent、任务与 Teams

- 发往已终止或失败 owner 的子 Agent 通知改投主线程；owner 结束时只清理自身的非 Agent 通知，后台子 Agent 的结果保持排队；通知入队后才标记已通知，并发终态路径去重；Agent 通知与 Workflow 一样转义并限长。
- 后台 Agent 结束时仍有待发的 SendMessage 文本，会再运行一轮投递（官方 stranded resume）；ESC 批量终止覆盖 parked owner，只报告实际终止的 Agent；子任务均已标记通知但没有结果的 parked owner 解除等待并报告完成。
- 达到 `MAX_SUBAGENT_DEPTH` 的 Agent 不再获得 Agent 工具（调用时检查保留）；解析后的 `Agent(x, y)` 子集传入子上下文；只有 fork 子 Agent 向下传递 querySource；移除 worktree 时只清除 worktree 字段；transcript 无变化时跳过周期性摘要 fork。
- 前后台续接为保留任务追加流式消息，后处理抛错时保持 completed，killed/failed 前刷新进度用量；恢复失败的 parked owner 获得结束时间与回收宽限期。
- Team 文件改用异步锁写入，成员移除、模式同步与隐藏面板可以持久化，TeamDelete 不再因残留成员被拒；TaskStop 与 SDK `stop_task` 可以停止 in-process teammate；交互、`-p` 与 mailbox attachment 三条 shutdown_approved 路径统一结束 teammate 任务。
- 任务收尾：bash 任务由 killTask 发出 SDK stopped 事件；Workflow 不再在 XML 通知之外重复发送 SDK `task_notification`；完成的后台主会话任务获得回收期限；Workflow 进度事件只保留最近 200 条；清空 mailbox 加锁，已读消息不再在每次轮询时重写。
- teammate mailbox 写入失败不再视为已投递：spawn 写入初始指令失败即中止并关闭新面板，shutdown 与 plan 审批报告未发送，广播列出写入失败的收件人；resume 能找回内置 teammate 定义，并拒绝 resume 无法恢复的 teammate 名称。

#### 启动、设置、Workflow 与 Mods

- 每帧开始时同步读取真实终端尺寸：此前产品繁忙时 Bun 推迟派发 SIGWINCH，resize 后仍可能按旧尺寸绘制数帧（实测最长约 250ms）；尺寸变化时沿用原有 resize 处理。
- 标签页的按键归属改为读取同步更新的焦点与 opt-in 状态：此前 `/config` → Stats 中快速按 ↓ 再按 Tab（或在 React 提交前到达的后续按键）会被外层设置页抢走，OpenAI 图表加载后的第一次 ↓ 可能被丢弃，刚进入图表就按 ↑ 也会把焦点交回外层。
- 提交输入时通过输入框句柄同步清空草稿；此前 Mods `prompt.read()` 要等输入框重新渲染才看到空草稿，提交的本地命令（如 Mods 建议）抢先执行时会读到刚提交的文本，高负载下偶发 `suggestion=hidden`。
- 原生终端采集的帧边界标记库在 Linux 上同样加载（仍只在设置 `CLAUDE_PRIVATE_NATIVE_JOURNAL_LIBRARY` 的采集环境中生效，普通会话不受影响），供 Linux 发布门禁记录逐帧证据。
- 移除 `main()` 提前注册的 SIGINT 处理器，Ctrl+C 进入 graceful shutdown，SessionEnd hook、清理注册表与 Mods 释放得以执行；`main()` 拒绝时以错误退出；退出时关闭 InteractiveTerminal PTY 会话。
- CI/测试环境只在没有其他凭据来源（`ANTHROPIC_AUTH_TOKEN`、apiKeyHelper、OAuth token 文件或非一方 provider）时才要求 Anthropic 凭据，`claude -p` 不再因此挂起。
- `/config` 修改默认权限模式只写 `defaultMode`，不再把 project/policy 的 allow/deny 规则复制进用户文件；"Use auto mode during plan" 显示运行时值，在策略或 flag 强制关闭时锁定；托管设置 `managedSourcesBehavior: "merge"` 对限制性键取最严格值。
- 设置来源的 plan 默认模式在 planModeAvailable 关闭时降级为 default 并提示，不再拒绝启动；显式 `--permission-mode plan` 仍报错。
- `/config teammateDefaultModel=<auto|inherit|model>` 与对话框写入相同值，拒绝选择器未列出的模型，行校验器在写入时执行；`workflowKeywordTriggerEnabled`、`skipWorkflowUsageWarning` 进入设置 schema，Dynamic workflows 行锁定为策略有效值。
- 声明式 Workflow 的默认并发上限 `min(16, max(2, CPU 数-2))` 与官方一样只在运行时排队，不再拒绝 spec：4 核及以下机器上含多个独立 phase 的 workflow 不再被静默丢弃，只有 spec 显式写 `defaults.maxConcurrency` 时才校验；单个 phase 的并发也受该上限约束。
- Workflow 终态任务在结束时间加面板宽限期后回收；交互式 `/workflows` 合并已持久化的运行记录，回收后的运行仍可只读查看；与官方一样只列出当前会话发起的运行（其他会话的运行可按 run id 查看），列表行指标以耗时开头（`0s · 2 agents · 4 tok`）。
- Workflow 启动只解析 meta 并编译脚本，不再预执行脚本体，语法检查在 Bun 1.3.14 与 1.4.2 下均生效，内联脚本（含覆盖已保存 workflow 的内联脚本）编译失败时不再在 `.claude/workflow-runs` 留下文件；失败的 `agent()` 返回 null 并列入完成通知的 `<failures>`，单次运行最多 1000 次 `agent()` 调用；resume 拒绝运行中或没有 journal 的运行。
- Mods 热重载期间不释放替换激活仍在使用的 MCP 服务器，Worker 退出时释放；`tool.call` 只在调用源自用户本人交互时附加 `consent`；hook 外启动的模型调用随激活卸载中止；首次 bind 失败不再让 `receive()` 永久等待。
- Mods `$.session.turns` 在 REPL、print 与 QueryEngine 共用计数；`$.env.set` 的写入随激活结束失效，拒绝重定向宿主凭据或向子进程注入代码的变量名；插件根目录轮询忽略 `node_modules`、`.git`。
- Mods 在 session.start、plugin.register 中调用 `command.run`、`prompt.submit`，以及在 turn.start、turn.step、prompt.mention 中调用 `prompt.submit`，均改为拒绝而非死锁；turn.complete 中可以提交 prompt。
- Mods Pane：点击未聚焦面板正文获取键盘焦点、点击外部释放；空 composer 且无对话框时 Escape 请求关闭未聚焦的可关闭面板；滚轮按 transcript 方式加速，重叠滚动按顺序应用。

#### 权限、模型与 Channels

- 自动模式对齐官方 2.1.292：Claude 登录与 API key 均可使用，移除 "Enable auto mode?" 确认，Shift+Tab 与 `--permission-mode auto` 直接进入，首次说明只显示一次；OpenAI 模式只在 ChatGPT OAuth 登录时以 "auto (Approve for me)" 提供；Claude 4.0 模型不进入自动模式。
- Claude OAuth 下获取服务端模型目录（按组织缓存，失败时回退旧缓存），`/model` 与 `--model` 列出并接受目录模型，Default 跟随账户或组织默认模型；effort 符号改为官方 xHigh/Max 样式。
- Channels 消息中的 `@path` 和 `@server:uri` 不再作为附件读取；内容中的闭合标签被转义，不能伪造其他来源的消息块。

#### 已知缺口（本轮）

- 已知缺口：Coordinator 模式不在默认构建中，需要构建时设置 `CLAUDE_CODE_RECOVER_FEATURES=COORDINATOR_MODE` 并在运行时设置 `CLAUDE_CODE_COORDINATOR_MODE=1`；MCP step-up 重新认证对话框、resource templates 与 completion、`mcp_tool` hooks、MCP Tasks、空闲超时、协议版本协商及 claude.ai connector 的 `mcp login` 仍未实现；前台 Agent 结束时待发的 SendMessage 仍会丢弃；headless 模式的非 sync 插件刷新尚未对齐；保留 marketplace 名称同时接受 anthropics 与 esonhugh 组织来源，此为有意保留；官方 `/code-review` 不走 workflow、官方 workflow worker 类型为 `workflow-subagent`，以及进入 REPL 前等待 served 模型目录（最多约 1.75 秒）尚未对齐。`/workflows` 子命令出错时（如 workflow、模板名或模板文件不存在或无效）没有任何输出，错误只写入 debug 日志，此为 v2.1.219 起的既有问题。
- 已知缺口：发布门禁的 `terminal-interaction`、`terminal-canonical-diff` 只差 `full_terminal_coverage`，`builtin-mods` 只差 `terminalEvidence` 的产品时序保留；两者要求完整 termios、无观测时序与真实 child read/parser/owner 证明，原生采集协议在 macOS 与 Linux 上都尚未实现，相关断言保持不变。

#### 原 v2.1.280 阶段（2026-09-30 至 2026-10-16）

- 验收基础设施：新增 Darwin shared-slot 原生采集器，保持原 write/writev/NOCANCEL 及 errno；丢失、截断、来源或时序不明继续拒收。修复 native probe 的空 packet 收据和异常回收，新增 live CAS/循环复用与 partial/EFAULT 回归。21 项局部 probe 通过；完整无 ACK Ink/TTY/输入验收未闭合，不宣称 Mods/UI 发布通过。

- 用量面板：对齐固定官方 2.1.292，读取 usage 接口 `limits[]` 中按模型划分的周窗口，在 `/usage` 的 Sonnet 行之后显示 `Current week (Fable)` 等允许列表内模型的用量；允许列表取 `tengu_usage_overage_included_models`，缺省为 Fable 系列，surface 行和其他模型不显示。响应头 `7d_oi` 窗口进入原始用量，`seven_day_overage_included` 限额文案为 `Fable limit`，SDK 限额类型同步。达到 Fable 限额后的 usage credits 确认对话仍未实现。
- 终端选区：选区滚动、输入跟随与复制去重已合入；`$.ui.selection()` 读取当前选中文字，存在可确定的消息归属时附带 `requestId`，并保留已持有的 VM 回调。完整 terminal/diff/browser Client 生命周期仍未通过验收。
- Mods 注册与类型：空模式 `!*` 不匹配事件，校验器识别合法 bare `on` helper；Worker 限制同一原始模式的重复注册。静态校验不执行 helper，重复调用的动态检查仍由 Worker 负责。声明测试复用各自的本地/官方编译缓存，保持原有期限与类型断言。
- 作者测试：每个文件的 HOME 放在作者目录之外；成功、失败和终止后只回收本次运行创建的 HOME 与内联插件目录，保留并发运行文件。测试 registrar 的异步注册、catch 和惰性流行为仍未合入，README 示例按当前可用入口修正。
- 会话与 Agent：加入拥有明确归属的 transcript 读取器，收紧带标签 Agent ID 的生成和解析；mailbox 写入成功后返回内部确认，释放锁失败单独记录。公开 transcript 接线、teammate 身份/恢复及确认回执的消费者仍有未提交部分。
- SDK 模型切换：队列消费等待已接收的 `set_model` 校验，紧随其后的用户消息使用新模型及其默认 effort；stdin 控制消息继续处理。普通 Sonnet 请求省略显式 `high` 的既有差异保持记录。
- 已知缺口：托管 Mods 准入依赖的原生文件监听测试、Client 故障次数和保留焦点测试仍阻塞相应产品组；caller chain、Worker reload 及 teammate 恢复不能据本轮局部通过视为完成。官方基线保持 2.1.292，既有 Button/Pane/diff 2.1.295 与 OSC 7501 2.1.296 专项不变。

- Mods 模块入口：对齐固定官方 2.1.292，hooks.json 接受不带 ./ 的文件名及嵌套路径；前导 / 仍从声明文件所在目录拼接，目录越界和外部符号链接继续拒绝。十组真实 CLI 的准入结果及 hook 回执一致；完整 hooks.json 和 Mods/UI 兼容仍待验收。

- Mods 文件状态：对齐固定官方 2.1.292，末端符号链接因循环或超过系统跳转上限无法跟随时，fs.stat 返回链接自身元数据并省略 realPath；路径中间的循环链接仍报错。macOS 13 组真实 CLI 完整回执逐字匹配；完整文件 API 和 Mods/UI 兼容仍待验收。

- MCP 指令上下文：SDK 连接保存 initialize 返回的 instructions，普通连接与 SDK 共用长度处理；对齐固定官方 2.1.292，将指令通过消息传给模型。默认上限 2048 个 UTF-16 单元，可用 CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH 配置正整数；截断避免半个代理对并打印原长度和上限。 磁盘记录及恢复上下文尚未对齐。

- SDK 动态 MCP：stdio 配置在创建连接前复制 `args`，省略参数数组时返回固定官方 2.1.292 的展开错误，失败结果仍可查询和移除；显式 `args: []` 可用。系统启动错误文案和完整 MCP 生命周期继续独立对齐。

- SDK MCP 元数据：连接成功后保存 initialize 返回的 serverInfo，状态回执保留服务器名称、版本和合法扩展实现信息；对齐固定官方 2.1.292。

- SDK MCP 状态：新增独立于 scope 的 source 定义来源字段，对齐固定官方 2.1.292 的用户、动态、插件和 SDK 来源；同步可选字符串 schema 与类型定义。完整 MCP/Mods 生命周期仍待独立对齐。

- 自动压缩来源：对齐固定官方 2.1.292 的原生 1M 模型默认值和未知模型窗口保护；保留显式 1M、已知旧模型、禁用自动压缩、已声明能力及 inference profile 的来源边界。共享解析结果同时用于远程状态和压缩阈值，避免 reactive 模式将受保护窗口误当作 `auto`；实际 API 超限后的 reactive 压缩仍待验收。

- SDK 模型切换：`set_model` 先验证自定义模型，再修改会话状态；失败保留原模型，返回官方 2.1.292 的具体错误和可选错误码。API 验证期限为 5 秒，超时取消请求，晚到结果不缓存；串行切换期间仍处理其他控制消息，类型和 schema 保留错误码。
- 自动压缩窗口：环境变量 `CLAUDE_CODE_AUTO_COMPACT_WINDOW` 对齐固定官方 2.1.292 的整数前缀、整值科学计数法和千位分隔符解析；限制为 100,000–1,000,000 tokens，再按模型窗口限制。无效值保留原有回退，压缩阈值和远程 `autocompact_state` 使用同一结果，非法／超上限值打印诊断。
- 新增隐藏选项 `--plugin-dir-no-mcp`：每次接收一个路径，可重复使用；保留插件命令和 Mods，跳过引擎的 MCP 发现。与 SDK 跳过来源合并，过滤重叠的环境变量来源，显式普通 CLI/SDK 来源仍可发现 MCP；托管策略拒绝在加载前生效。
- 会话插件路径：`--plugin-dir` 和 SDK 启动来源支持父目录、ZIP、大写扩展名及单层包装目录；跳过 MCP 的来源标记随展开结果保留。ZIP 按内容复用缓存，更新时发布完整目录，失败时保留旧缓存；预览更新不替换运行中的版本，退出清理会话缓存。
- SDK 启动插件：新增 `--await-initialize`，在启动加载前接收 `initialize.plugins`，支持跳过 MCP 发现、保留后续输入及托管策略拒绝；重复初始化只返回 `plugins_applied`，不动态加载插件。空白行和无结尾换行的处理对齐固定官方 2.1.292。
- Mods 自身预算排除调用 hook 前的 UI 权限同步等待，避免插件尚未执行就被误判超时；保留默认 50ms 编辑预算。普通/Vim 真实 CLI 的填入、编辑回执、预算和 composer 绘制与固定官方 2.1.292 一致，完整 UI 和 Client 生命周期仍待验收。

- 插件缓存：对齐固定官方 2.1.292 的 14 天孤立版本保留期和临时目录名规则，保护已安装引用、新临时目录、ZIP 与目录重填，保守处理安装记录读取失败并避免跟随标记/版本链接。macOS 真实启动的保留、清理及文件内容结果与官方一致；其他平台和存储后端仍待验收。
- Mods guard：运行时名称与存储 ID 对齐 `cc-plugin-sec-default` / `cc-plugin-sec-default@builtin`；排序配置保留官方旧别名 `sec-default@builtin` 并归一化大小写，阻止外部插件冒充宿主 guard。只有管理员策略或服务器已验证的远程策略可以显式移除 guard；磁盘缓存继续提供普通策略值，但其 `prependPlugins` 不能撤销 guard。固定官方 2.1.292 的默认、缓存空排序、自定义排序和新旧名称真实启动场景通过对照；远程刷新及跨平台管理员来源仍待验收。
- Mods 工具权限：`tool.check` 回执补齐经典 Hook 事件来源、与最终裁决相符的嵌套规则及 allow／ask 的命中规则回退；公开查询不运行经典 Hook。经典命令 Hook 的拒绝消息补齐事件／工具错误前缀，且保留策略来源，防止格式化影响受保护的策略裁决。固定官方 2.1.292 的四个真实 CLI 场景中，经典 Hook 结果和权限查询回执一致；完整工具契约继续独立验收。
- Mods 作者工具回执：从最终工具消息生成公开结果，区分权限／插件拒绝与普通执行错误，合成结果保留 mapper 生成的文本；内部引用、只读标记与模型上下文继续留在 middleware。新增作者、工具、结果类别、文本长度和耗时诊断，不记录参数值。固定官方 2.1.292 的八个有效回执结构一致；插件拒绝归因的后续修复见下一项，完整工具契约继续验收。
- Mods 权限归因：真实工具检查保留相同裁决的原权限来源、已批准输入和空原因时的拒绝消息；只有实际调用 `next` 才采用核心输入改写。改变裁决时按匹配插件名单生成拒绝／审批消息，短路仍保留匹配插件、重复注册只计一次，并区分缺省和空字符串原因。新增工具、核心调用状态、hook 裁决和插件名单诊断。固定官方 2.1.292 的十一组真实 CLI 场景中，查询、调用和事件记录逐项一致；connector ceiling 及完整工具生命周期继续验收，子 Agent 检查身份的后续修复见下一项。
- Mods 工具检查身份：真实子 Agent 的权限检查携带与 `tool.call` 相同的 `agentId`，主循环、作者工具调用及公开查询不冒用 Agent 身份。恢复省略的宿主元信息，拒绝显式改变固定字段，并返回带实际插件名与字段名的 `HooksError`。增加 Agent ID 和检查阶段诊断，不记录参数正文。固定官方 2.1.292 的四个真实 CLI 场景中，按调用 ID 核对的身份、查询及完整错误一致；原始请求交错仍有差异；控制子任务返回时机后双方均产生额外完成请求，请求数量不作为独立失败判据。完整 Agent 生命周期继续验收。
- Agent 启动回执：对齐固定官方 2.1.292 的内部元信息提示、SendMessage 摘要参数及等待完成通知的操作说明；可读输出路径缺失时使用无路径回退，不再生成空 `output_file`。三项完整文字断言和两组真实 CLI 文字对照通过；条件共享目录提示、其他结果分支与完整 Agent 生命周期继续验收。
- Mods 不可用工具：`$.tool.call` 和 `$.tool.check` 抛出带实际调用插件名的 `HooksError`，作者输入不能伪造归因；保留动态工具退役后不可执行的检查。新增方法名、工具名和不可用结果诊断，不记录参数值。固定官方 2.1.292 的 Bash check／call、Read check 三项真实错误回执一致。
- Mods 作者诊断：`plugin validate` 保留 hook 注册顺序和各自 matcher，展示正则、列表、嵌套字段及可追踪常量；仅在没有直接调用时列出排序、去重后的 helper 来源，静态扫描不执行模块代码。固定官方 2.1.292 的七个 CLI 场景中 hooks/calls 输出一致；其他警告和诊断仍待对齐。
- 终端状态：按固定官方 2.1.296 探测 OSC 7501，使用 root 主记录、状态/等待种类、任务进度及后台任务子记录；仅发送变化，删除和退出时清理。无应答、禁用终端标题及后台会话不发送报告。等待消息包含完整命令、路径或 URL，与官方一致；缺少数据源的活动文本和回合结束摘要仍待接入。
- 远程 SDK：发送 `active_goal` 与 `autocompact_state`，同步目标、模型及活动压缩窗口变化并去重，切换 session 后失效旧快照，退出释放订阅；普通本地会话不发送这两类帧。已核对六个固定官方 2.1.292 初始化场景；窗口简写解析和 `set_model` 校验回执差异仍待修复。
- Mods 修复：公开 telemetry 调用恢复经过 hook 链和内置发送门控；notice 对齐 AskUserQuestion 底部位置；headless `turn.complete` 的 `command.run` 不再等待被当前 hook 持有的队列。保留 Privacy Mode，完整交互及多插件生命周期继续验收。

- 修复 Mods Pane 已显示但快捷键尚未登记、或重绘后仍指向旧 drawing 的时序窗口；action 在 layout commit 同步登记和释放，保留可核对动作/代次/准入状态的调试日志。

- 内置官方 diff Mod 的固定来源升级至 2.1.295；校验最新完整模块、身份模块、原始注册闭包及 scan，打包与运行加载同一来源。沿用官方最新 dock 行数、滚动偏移及无顶部留白布局；保留损坏/过期归档的明确错误与原生恢复，完整 UI/发布验收继续独立结算。见[diff 来源记录](docs/research/mods-shipped-diff-295-20261010.md)。

- 对齐官方 2.1.295 Pane 的控件/标签/关闭位置焦点环、可滚动内容优先级及标签选中/hover 样式；RenderElement Button 鼠标激活保留自定义键盘槽位。内部关闭位置移动经过真实 ui.focus 协商及取消/迟到保护，不改变作者公开 undefined focus 的释放含义；修复 Client Input 后 Tab 导航，完整发布门禁仍独立结算。见[Pane 焦点记录](docs/research/mods-pane-focus295-20261009.md)。

- Mods Button 对齐官方 2.1.295 的字符串/Text children、稳定 guest handle 和绘制持有生命周期；作者声明按固定摘要投影两个 Button 定义，其他声明仍为 2.1.292 基线。终端补齐挂载点击稳定期、窗口激活/点击处置和语义输入批次刷新；新增真实 Worker、Ink 与隔离终端验收入口，完整 Mods/UI 与发布仍待闭合。见[Button 验收边界](docs/research/mods-button-295-validity-20261009.md)。

- 对齐官方 2.1.295 绘制后的 hover 重新命中、四次连续变化后的 1000ms 暂停、指针恢复、文本内部空格点击及可见 absolute 溢出命中/按轴裁剪；Button、Box 和 Text 的内部类型与 host 属性分别接线。专项验收增加静止指针、按钮移动和 resize 样式检查，完整 Mods/UI 与发布门禁继续独立结算。

- 修正 native resize 消费层把 broker 已读 tail 等同内核 write 前缀的误拒收；继续用原 Mach/write 记录重算前缀并核对原件、唯一请求窗口和后续物理帧。保留历史失败收据，新增 tail 落后正例及越界负例，不据局部回放提升完整 native 或发布结论。

- Builtin 终端验收在原 sandbox 内启动 native broker，在 ready/Popen 前固定普通屏幕起点与原始 parser 状态；按实际输出前缀和物理 marker 比较普通屏幕帧。归档重验依据同次回执读取副本，保留原 JSON/摘要且不依赖原 cache；删除守卫按实际 backend 分别校验 native 或 legacy 关闭原件；child 读取核对全部 broker 字节，并只按实际查询识别终端应答。APFS 副本保留独立 inode 与完整逻辑字节，避免为稀疏 journal 分配空槽；完整输入归属、时序与发布门禁仍单独验收。见[验收范围](docs/research/mods-builtin-native-normal-root-validity-20261009.md)。

- native 终端验收记录实际 child 的 read/readv/NOCANCEL、errno 和不可变成功前缀，补齐 PTY 别名、短读、EOF、EAGAIN/EBADF/EFAULT、容量不足与非法元数据拒收。实际 CLI 回归核对唯一 /exit 字节并输出独立读取证明；parser、消费 owner、状态与帧因果及时序门禁继续保持未覆盖。

- 修正原生终端验收消费者的bounded/full与legacy条件混用；按登记协议核对必需原件，并分开结算资源关闭、物理证据与完整覆盖，未覆盖的完整门禁继续失败。

- 修复 builtin 证据归档后原始 producer 路径与 archive 路径的校验回归：保留原始启动记录字节，以同次归档收据和 parent 登记核对映射及摘要。补充源/目录替换、缺失归档、完成标志和耦合摘要伪造的拒收回归；完整终端覆盖及发布结论仍单独验收。

- 验收有效性：resize控制器保存真实Mach send/return与caller身份；独立回放按同案时钟关联内核ACK和实际正输出帧，异步发布尾不充当执行时间。旧Native50的27通过/3失败保留，完整input owner、timing和发布仍未通过；见[请求时钟处置](docs/research/mods-native-driver-clock-validity-20261009.md)。

- Mods process.run：宿主合并信号保留首个原始取消原因（包括false/null/0/空字符串）；实际operation signal交付core，公开失败按固定官方2.1.293的HooksError语义包装。补齐独立截断标志、恰好4MiB的UTF-8边界和真实start/stop/TERM/KILL/close摘要日志；终止允许2000ms宽限并复验PID起始身份，处理helper首次失败后恢复与group TERM失败后的PID兜底；终止失败保留errno、identity查询exitCode、后代未知状态与原取消原因，避免无界结算等待及把查询失败当作退出。完整input owner、无观测时序、终端/Client发布验收仍未通过。

- 修复原生终端验收报告被旧格式拒收的问题；严格校验实际resize请求与后续绘制帧，CLI fixture在真实命令前后保存请求与返回边界，故障fixture原子发布实际EAGAIN回执，保留完整门禁未通过状态。使用方法与证据边界见[原生报告消费契约](docs/research/mods-native-report-contract-validity-20261009.md)。

- canonical 验收接入真实 native marker/write span、host launch 与 Mach geometry，严格关联当前动作窗口、DOM pane 和零输出的同 root 来源；保留合法失败 write/retry 与原 errno，resize 严格绑定发送前边界及实际 ACK/返回配对，最终认证已记录的 exact frame，原始输入文件 exclusive/no-follow 0600 创建。live、最终及归档重验一致，旧 resize RED、child input owner 和完整发布仍未闭合，见[原生 canonical 绑定](docs/research/mods-native-canonical-binding-validity-20261009.md)。

- 验收采集：原生writer批处理已排队prefix，避免重复重建已发布帧；producer退出与外层collector EOF分阶段核对，保留原关闭预算、内存上限及全量原件拒收。Native43完整30项27通过3失败，真实关闭/完整90帧与122项IO已保存；CLI/frame文件14通过1个resize失败。受控积压正例不替代真实UI或完整发布，见[发布积压与关闭验收](docs/research/mods-native-publication-close-validity-20261009.md)。

- 验收有效性：native身份/退出分别绑定实际关闭原件，拒收错误JSON类型、FIFO/链接及不完整diff子测试；新增真实CLI原件负例和关闭状态清理回归。15项完整CLI/frame文件通过；Native41 完整默认动态矩阵及原有七项追加目标共30项：27通过、3失败。完整时序、input owner和发布保持未通过。见[原生身份验收处置](docs/research/mods-native-identity-validity-20261009.md)。

- 原生验收实时前缀：默认 broker 通过有界独立 writer 发布真实 frame/IO，拒收溢出、篡改和 final 原件不一致，不新增产品 ACK。新二进制完整12项 CLI/frame文件及相关回归通过；Native40 完整30项27通过3失败，旧后端字段关联、输入owner、时序与完整发布仍未闭合。见[实时前缀验收](docs/research/mods-native-live-prefix-validity-20261009.md)。

- Workflow 等待实际 Agent 任务终态，转后台继续同一 stream；转发真实进度，取消保留原原因并隔离无关 Agent。完成、失败与停止通知绑定 task/tool ID、已测用量和输出，暂停不发送终态通知，结束 run 不重复执行或通知。详见[生命周期验收](docs/research/workflow-agent-lifecycle-validity-20261009.md)。

- native resize 验收：owned broker 在真实 `TIOCSWINSZ` 前后记录 Mach 时钟与内核尺寸；时钟跨 JSON 使用精确 uint64 十进制字符串。独立回放按 syscall prefix 应用尺寸变化，在帧输出结束点逐 cell 比较；重叠、身份/几何不符及缺失括号继续拒收。真实默认 CLI 的一次 resize/正常退出局部回放已通过，完整 native 与发布门禁继续保持未通过。

- 首次 seal 拒收：native broker 关闭时从内存原件提前固定 producer expectation，sealer只读并绑定prepare身份，禁止从当前cleanup重新生成摘要；真实first-seal复制负例拒收删input/重编号/改两份cleanup。该证明以prepare及producer原件保持独立为前提。

- IO 原件完整性：owned broker 正常关闭时固定摘要/数量/末尾 identity，并由独立expected绑定；回放要求完整连续raw覆盖，拒收裁剪、重编号与IO/cleanup耦合改写。完整几何历史、输入owner与完整验收继续保持未通过。

- 验收拒收：默认 native capture 显式绑定 backend 和 IO 初始几何，没有 native 括号的 observed resize 不允许固定尺寸回放的局部通过；缺失或不匹配的几何收据保持失败。Python broker/replay 入口禁止生成源码 bytecode，新增拒收及初始化回归；完整发布验收未通过。

- 默认终端验收采集接入 Darwin shared-slot broker：预先绑定 observer，原生执行期间用有界内存保存记录，不等待 frame ACK 或同步落盘；溢出保持失败且继续 PTY 转发，退出后保存原件及故障收尾。新增真实默认 broker 启动/退出和预存文件拒收回归；完整 geometry/input/时序与发布门禁仍未通过。

- 验收证据：将 Darwin native journal 接入实际 Ink layout/write/snapshot，私有采集模式关闭旧 FIFO ACK 和同步 frame mirror；回放重新绑定原始 packets/raw、registration 与本轮身份，拒收同时改写 output/cells 的派生数据。新增真实 CLI 固定几何逐帧及 tmux 启动超时回收；完整默认 no-ACK/resize/input/diff 生命周期和 Mods 发布门禁仍未通过。

#### Mods 焦点组合键

- 已持键 Pane 的裸 Tab、Shift+Tab、上下键和人工 Band 导航保留同插件、同 key 控件的独立槽位；自动或改写焦点保留首匹配规则。私有宿主回执区分真正接受与 withholding，避免按相同坐标误移焦点；请求被 withholding 时，改写回执也保留已获焦的原槽位。人工 Pane 跨插件导航携带实际目标 plugin，维持 person 来源，作者公开参数不增加内部字段。

- 草稿实际改变时作废挂起焦点请求并清理控件 holder；显式持键后允许非空草稿的自动首焦。跨插件同 key 按已协商的 plugin 与 element 选择真实 DOM owner，避免回执与实际按键归属分离。
- `release-check` 增加 README 测试路径检查；历史工作区未交付的夹具从当前可执行用法中分开记录，缺失路径继续拒收。

- 补齐官方 `abovePrompt:focus` 与 `abovePrompt:toggle` 默认定义和宿主操作，依次访问 Band 实际控件、可见 Pane 正文及 composer；未持键面板不再提前抢占裸 Tab，避免组合键前缀遗留导致下一次 Tab 被取消并吞掉。
- 焦点回归同时核对组合键终态、宿主快照与实际 DOM 控件，覆盖官方 diff 的 source、空 base 控件和独立 Tab 导航；验证环境启动失败与未闭合的物理帧证据单独保留，完整官方兼容及发布门禁继续执行。

#### 终端验收帧关联

- 明确区分实际输出事务与零输出逻辑观察；仅在start/end之间发生真实resize且原始输出区间为零时，比较resize前状态，然后完整回放外部变化。字符、宽字符、样式、光标、buffer、root和后续新geometry检查保留。
- 补足输入/几何/逐帧及退出收据的封存和fresh replay；未知、缺失、错案、跨运行和不完整清理继续拒收。第30轮29项中23通过、6失败，完整验收仍未通过；无需ACK的采集链仍在开发。

#### 终端 broker 生命周期

- 增加可运行的真实 PTY broker 和回归脚本，修复部分启动泄漏、恢复 TTY 失败跳过清理、waitpid 状态登记与终态回执的信号窗口；保留原始 EOF/退出事实、失败原因和逐项清理错误。
- 源缓存删除拒绝异常完成、未观察 physical EOF 或有清理错误的回执；旧格式和缺证据保持失败并保留原件。
- [有效性与用法](docs/research/mods-broker-lifecycle-validity-20261008.md)记录真实 RED、测试超时/沙箱错误处置及完整验收边界；不声称同步 ACK 时序等价或完整 Mods/UI 已通过。


- 修复内置 Mods 验收缓存含 FIFO 时归档失败；限定排除并记录真实 IPC 端点，校验源/副本 manifest，保留原报告字节。归档失败、producer 缺 EOF/reap 或删除前最终快照失配或出现新增/替换特殊端点时保留源缓存，业务及终端门禁继续独立拒收。见[归档有效性](docs/research/mods-builtin-evidence-archive-20261008.md)。
- 修复显式 nested Agent 在工具已可用时仍被跳过解析的问题；缺席/禁止时保留类型元数据，权限与深度检查继续生效。使用和同轮验收边界见[嵌套工具准入](docs/research/mods-nested-agent-availability-20261008.md)，完整发布验收仍在进行。
- 增加 Darwin 原生 syscall 输出观测与严格字节验证：包含 NOCANCEL、别名 fd、部分写入、errno 和独立 pipe/PTY EOF；采集无 ACK，不完整证据拒收，启动与故障实验不替代完整 UI/时序验收。使用方法与边界见[原生采集记录](docs/research/mods-native-write-capture-validity-20261008.md)。
- Mods终端观测绑定已提交DOM的私有身份、实际焦点与几何；保留合法plain空Button的逻辑焦点席位，缺失/隐藏/foreign控件仍拒绝。第十七轮29项27通过2失败；干净源码第十八轮29项22通过7失败，首次Tab未前进及终端收尾未通过，整体验收仍失败、同步采集时序仍不等价；实现与必验边界见[终端验收有效性](docs/research/mods-terminal-evidence-validity-20261008.md)。
- 接通 Mods Pane / PaneField 的 `Ctrl+X X` 人工关闭与自定义 `pane:close`，覆盖 Input/Select 和真实 Band consumer；关闭 hook 前释放宿主与字段焦点，阻止被否决关闭后的旧焦点请求迟到恢复。使用与验收边界见[关闭与验收记录](docs/research/mods-pane-close-and-acceptance-20261008.md)。

- 完善 code-review 空变更 Scope 的同轮原生身份、请求回执和通知核对，保存专属输入快照；最终汇总重验全部快照与证明哈希。修复 provider 收尾后 wire 空表、请求线程提前结算和合法异步时序误拒绝。
- 收紧发布验收：追加目标也必须有同次运行的有效断言；缺失或未声明的证据、仅空文件或目录不能通过。`--targets builtin-mods` 保留其他必验目标及独立 readiness，readiness 和本地生命周期使用隔离 dummy 认证。测试入口执行全部已定义的 retained 回归。
- 接通远程 prompt 编辑、补全及元素焦点，18 类客户端控制均有运行入口；对齐只读事实、UTF-16、Unicode 候选、排队/撤销、渲染焦点、控件归属、迟到 deny 和 system/ui_focus。使用方法见 README，固定官方 2.1.292 对跑与完整验收边界见[编辑与焦点专项](docs/research/mods-remote-composer-292-20261008.md)。
- 修复 Mods capability 异常 catch 对 Proxy 原型和 name getter 的执行风险，保留安全消息和原始错误身份；真实 Worker、编译故障注入与其范围见[异常边界专项](docs/research/mods-capability-error-audit-20261008.md)。
- 修复 Mods 宿主与嵌套回调的取消原因丢失：保留原始错误对象、预先取消和局部 clock 信号，继续执行撤销、进程回收及有界 stream 收尾。详见[取消与缺口复核](docs/research/mods-cancellation-audit-292-20261008.md)。
- 远程滚动：SDK `ui_scroll` 与插件 `$.ui.scroll` 共用视图位置；接通排队增量合并、只读事件信息、程序移动后的过期回执拒绝、按所属插件查找控件位置，以及 `system/ui_scroll` 与跟随末尾推送。详见[滚动专项](docs/research/mods-remote-scroll-292-20261008.md)。

- 集中完善 Mods 生命周期与作者工具、官方 2.1.292 类型与 diff、终端及部分 SDK UI、Agent/fork 和会话恢复；开放 Channels，修复 OAuth 与模型缓存隔离，增加 OpenAI Daybreak 配置，并保留 Privacy Mode。

- 新增无终端 Mods Pane 登记与 SDK 列表、显示、焦点、关闭控制；支持 system/ui_panes 状态推送，焦点请求和实际焦点分开保存，按远程 viewport 放置等待项。
- 对齐 Pane 同 ID 更新的插件归属、可选属性替换、跨插件关闭、重复关闭去重、异常恢复及标题 Unicode 校验；关闭时撤销外部绘制与 Client 地址。

- 原生验收对零写入观察新增原始 marker/全部 syscall 前缀证明和明确的 pre-layout 比较边界；实际输出事务与 resize 重叠继续拒收。专项修正官方 Button 点击后的键盘焦点前置，增加关闭位置往返；本地焦点差异及完整发布仍未通过。

### 测试覆盖

- PR #5、#6、#8、#10、#11、#13、#14、#15：每项修复都有先在修复前失败、修复后通过的回归测试；PR #8 中断言旧 Agent 权限模式行为的测试按官方 2.1.292 预期更新。
- 上述 PR 合并后，全量测试按文件隔离运行，剩余失败与合并前基线一致，未新增失败；`make release-check` 通过。
- 每个 PR 均用新构建的 binary 与合并前 binary 做 A/B 验证，交互场景（如 PR #10 的 REPL 插件重载）用脚本驱动 tmux，PR #13 等以非交互 CLI 对照为主；该验证按 PR 分别进行，不等同于完整发布门禁。
- 2026-10-14 至 2026-10-17 的直接提交除 `8153447`、`3b0a568`、`d326fc5` 外均附带定向测试，结果以各提交为准，本条目不另作完整验收结论。
- 发布构建所用 Bun 从 1.3.14 升级到 1.4.2（`packageManager` 与 release workflow），`bun install --frozen-lockfile` 在 1.4.2 下沿用现有 `bun.lock`。
- 固定 Bun 1.3.14 下按文件隔离运行全量 753 个测试文件，与 Bun 1.4.2 对照：发现并修复 1.3.14 下 Workflow 语法预检失效；基线失败中 5 个过时测试按代码与官方 2.1.292 行为更新，`workflowSpec` 随 Workflow 并发修复通过，其余失败均归因于环境（需 macOS、root 运行、容器缺 zsh 或不回收孤儿进程、4 核下的固定超时），另有 `Stats.openai` 依赖固定 100ms 等待而不稳定；Bun 1.3.14 构建的 binary 通过 `--version`、`--help`、`mcp list`、`plugin marketplace list` 冒烟。
- 发布门禁新增 Linux 实现（`docs/research/linux-release-gate-design-20261019.md`）：`scripts/linux-sandbox-exec.py` 以 user/mount/net 命名空间与 Landlock 替代 `sandbox-exec`（禁网模式另加 seccomp 拒绝 IP/packet socket 与 io_uring），执行前逐项自检越界；`scripts/native-terminal-journal-linux.c` 以 seccomp `RET_TRACE` + ptrace 采集 Bun 的裸 write 系统调用，写入与 Darwin 相同的共享槽日志并以 `LINUX_V1` 区分方法集；`mods-process-spawn`、`builtin-mods` 与两个终端 target 在 Linux 上运行，机制不可用时直接失败，retained 模式仍只支持 macOS。Darwin 的隔离与采集方式不变；`builtin-mods` 的终端证据对原生采集改用原生校验器，这一修正在两个平台同样生效（产品时序要求不变，结论仍为未通过）。Linux 原生 normal origin 记录实际 tmux 版本，Darwin 仍固定 tmux 3.6b。Linux resize 区间打开期间，追踪器扣住产品的 SIGWINCH 与新写入；已返回但追踪器尚未记下返回时间的写入完成登记后，区间才会打开，避免负载下误判写入与 resize 重叠。Linux 门禁的环境要求见 README。
- `release-validation` 四路门禁在 `97ed301` 上通过：相关测试按文件隔离在 Bun 1.4.2 下运行（694 个文件，除 DiffSidebar、processRunPsFailure 环境基线外通过；`examples/mods` 下 3 个需 Mods 测试运行器的文件运行方式不匹配、未计入；关键测试另在 Bun 1.3.14 下通过）；`make release-check` 通过；`built-claude` 两轮完整 binary 矩阵（一轮加 CPU 负载）29 个 target 全部记录，除已知缺口中的 `full_terminal_coverage` 与 `builtin-mods` 产品时序外全部通过，另有脚本驱动的 tmux 场景覆盖 Workflow 语法预检与并发、目录 marketplace、`/workflows` 会话范围、提交草稿、Stats 嵌套 Tabs 与启动期 resize；版本与文档审计通过。门禁期间修复的 Linux resize 区间、tmux 漏收 SIGCHLD、`/goal` 草稿恢复均附回归测试；三个仅在 Linux 暴露的测试改为在 Linux 上实际覆盖其契约。
- 首次推送 `v2.1.292` 后 release workflow 四个平台均在 `Verify CLI version` 失败：Mods 测试运行器对 `node:vm` 使用具名导入，打包后 `dist/cli.js` 在未开启 `--experimental-vm-modules` 的 Node 22 下链接失败；npm 未发布。改为命名空间导入，`make release-check` 增加与 CI 相同的 Node 构建、`--version`、`--help` 检查（构建到 `dist/` 下独立临时目录，不覆盖与 `make build` 共用的 `dist/cli.js`），修复前该检查失败、修复后通过。
- 移动 tag 后的第二次 release workflow 中，Linux 与 macOS 构建通过，Windows 在 `Verify CLI help` 报 `Mods Button declaration source identity changed`：仓库没有 `.gitattributes`，Windows runner 默认 `core.autocrlf=true`，检出时把 `assets/mods-2.1.292.d.ts.txt` 与 `assets/mods-button-2.1.295.json.txt` 转为 CRLF，SHA-256 与 `buttonChildrenDeclarations.ts` 中固定值不符。新增 `.gitattributes` 将 `/assets/**` 标为 `-text`；回归测试用 `git -c core.autocrlf=true cat-file --filters` 模拟该检出并比对存储内容，修复前失败、修复后通过。
- 第三次 release workflow 的 `npm whoami` 返回 401：npm 已撤销 classic token，granular token 有效期上限 90 天，不再适合长期存放在 CI。发布 job 改为 trusted publishing：job 级 `id-token: write`，发布前用 Node 24（npm 11.5.1+），删除 `NPM_TOKEN`、`_authToken` 与 `npm whoami`；`prepare-npm-package` 为主包与平台包写入指向本仓库的 `repository` 以通过 provenance 校验。`scripts/build.test.mjs` 断言上述 workflow 与包元数据，修改前失败、修改后通过；需在 npmjs.com 为 5 个包配置 GitHub Actions trusted publisher（`Esonhugh/claude-code`、`release.yml`）。

- 用量面板新增投影函数、Ink 渲染和响应头/文案三组测试，先在 HEAD 复现缺失行后通过；真实 CLI 的 `/usage` 面板与固定官方 2.1.292 对照见本次提交记录。
- 各提交在纯 HEAD 加候选补丁中通过类型检查、lint、对应测试及提交门禁。runner 的清理场景在真实子进程中连续五轮通过；相同成功/失败场景的三端 CLI 结果一致，候选清理范围更接近官方。
- 模型切换回归先在 HEAD 源码和二进制中复现；校验延迟 1.5 秒的三方对照确认候选使用新模型和 `medium` effort，其余场景没有新增差异。该受控 API 验证不代替完整 UI 或真实模型质量评估。
- 模型结果补充原有 SDK effort、fork 回执、Worker classifier 和不透明 provider 值测试；mailbox 使用真实文件及注入的解锁错误验证确认结果。被阻塞的新测试保留在工作区，未作为通过项提交。

- 在两个现有测试文件中增加 28 组环境值回归及生产阈值断言；16 组 macOS 真实 CLI 对照固定官方 2.1.292，覆盖上下限、非法值、设置回退、百分比和普通本地会话。设置／实验配置解析保持原有语义；远程 Mods 不可用提示仍与官方有差异；完整压缩引擎和 SDK 生命周期继续单独验收。
- 跳过 MCP 的 CLI 入口新增 7 项参数和环境过滤测试；37 组 macOS 真实入口对照固定官方 2.1.292，通过命令发现、初始化回执、session.start 文件标记、MCP 启动/握手/工具发现、来源优先级与托管拒绝验收。远程/CCR、故障重连及完整 UI 生命周期继续单独验收。
- 会话路径新增 9 项测试，覆盖父目录分类、ZIP、缓存刷新、损坏/越界归档和预览保留；固定官方 2.1.292 的 8 组普通 CLI、16 组 SDK 启动路径对照通过。该对照只验收命令发现、初始化回执、退出/错误输出及路径约束，不包含隐藏 CLI 选项、完整 MCP 握手或 UI 生命周期。
- SDK 启动插件新增 18 项确定性测试；19 组真实 stdio 对照覆盖初始化回执、命令可见性、MCP 发现与握手、文件输入和策略拒绝。完整 SDK 字段与远程传输不计入本项兼容结论。
- 作者诊断：7 项定向测试由失败转为通过，CLI 旧预期依据官方实测改为精确 matcher/helper 输出；隔离 `--changed` 门禁、六个相邻文件、类型、lint 与构建通过。只验收 hooks/calls 文本，不宣告全部 `plugin validate` 输出兼容。
- OSC 7501：四个定向文件 43 项通过；真实 PTY 对照包含权限、提问、完成、错误、焦点/按键、关闭开关和退出清理。后台子记录 working/title/clear 已对照，父子根时序及缺少数据源的两类 msg 不计为已通过。
- 远程 SDK 状态流：5 项定向测试、隔离提交门禁及六个官方 CLI 初始化场景通过。共享工作区仍有 Vim、声明等测试失败；隔离提交通过不等于整个工作区、完整 Mods/UI、diff、浏览器 Client 或发布通过。

- Native39 完整门禁正常收尾：30项 / 27通过 / 3失败。code-review、workflow、workflow-retry-partial-failure、workflow-failure-detail 均通过最终验收；其余失败为 builtin-mods、terminal-canonical-diff、terminal-interaction。整体仍未通过。 完整源码回归和默认验收入口通过，子测试执行数量及日志保留；共享 WIP 的私有合并回归另验，不冒充同一 binary source。原生帧关联、输入 owner、终端时序与完整 Mods 发布继续保持未通过。

- 接通 $.process.spawn 真实子进程、同步流、raw/wrapped receipt、middleware 与环境归属；正常返回保有流，超时及卸载停止自己的孩子，catch 使用新信号。新增 Worker、严格作者类型及 plugin test runner 矩阵；最终14文件746通过、7项原有skip、0失败，私有合并快照44通过。新binary在Native36通过此能力的八项CLI契约和最终原件重查；完整门禁24通过/6失败，不能宣告Mods/UI或发布通过。见[流专项](docs/research/mods-process-spawn-validity-293-20261008.md)。
- process.spawn 真实作者 CLI 入口成为必需 mods-process-spawn target；driver持有关闭摘要、binary/probe/root和全部proof map，最终必须固定唯一断言ID并重读全部原件、重新计算契约。缺target及七种最终误接收的默认入口RED保留，修复后默认回归通过。

- Native35 两批修复的准确合并source：28 collector、11真实CLI/frame、4 buffer、89 Bun及release-check通过；完整29项仍23 passed/6 failed。129帧/5owned resize与终态native/IO摘要匹配、资源清理完整，整体native/Mods/发布仍failed，见[最终处置](docs/research/mods-native-payload-closure-validity-20261008.md#native35-最终处置)。
- 原生终端证据补充真实 tcsetattr 的内核前后模式及 syscall 括号，按实际 output flags重放write/frame/resize prefix；覆盖失败errno、overflow及歧义拒收。完整 mode/input/lifecycle仍未通过，见[模式观测记录](docs/research/mods-native-termios-observation-validity-20261008.md)。
- 首封native验收另核对终态IO摘要与producer ioClose，拒绝独立重放后修改输入清单仍借旧physical通过。
- 首封native验收固定内存来源的raw/records/metadata摘要，拒绝producer与IO不变的等长write/raw/snapshot耦合篡改；解码只消费已校验bytes，最终manifest再次匹配。真实首封RED/GREEN及边界见[内容闭包记录](docs/research/mods-native-payload-closure-validity-20261008.md)。
- Native33 本批冻结候选完整默认矩阵及追加项29/29记录、23 passed/6 failed；真实diff与交互125帧、五次owned resize的有限物理回放通过，正常EOF/reap及资源清理完整。整体native/Mods/四路发布仍未通过，失败分类与原始manifest见[resize验收记录](docs/research/mods-native-resize-bracket-validity-20261008.md#native33-最终处置)。

- 关闭功能干净候选的相邻四文件 291 项通过，`make release-check` 通过；共享工作区冻结候选的相邻五文件 308 项、验收驱动回归、类型与构建检查通过。完整 29 项真实终端矩阵已执行，26 通过、3 失败，整体未通过；不能将源码结果视为完整 UI/diff 或发布通过。详见[关闭与验收记录](docs/research/mods-pane-close-and-acceptance-20261008.md)。

- 本批验收器干净候选33项、保留工作区 WIP 的提交后像40项 retained 与原有断言通过。最终封存修复后的完整私有工作区矩阵28项执行、26通过、2失败，整体未通过；[Scope 与封存复核](docs/research/release-scope-identity-validity-20261008.md)记录真实失败、制品及范围。
- 验收器六个缺口均有干净 HEAD 的失败对照，修复候选的原有断言和 25 个 retained 回归通过。完整工作区的新制品矩阵仍为 28 项执行、25 通过、3 失败，整体未通过；帧诊断不能代替完整终端验收。详见[验收有效性记录](docs/research/release-acceptance-validity-20261008.md)。
- 已完成分项回归、类型与构建检查；18 类远程控制已接通，完整 UI/diff、浏览器 Client 与发布矩阵仍须闭合；已修复此前 host callback 取消回归，验证范围见[取消专项](docs/research/mods-cancellation-audit-292-20261008.md)。当前结果见[实现审查](docs/research/mods-implementation-audit-20261007.md)，逐轮证据见 [mods-test.md](mods-test.md)。

- SDK Pane 的真实 Worker、协议类型与官方 2.1.292 / 新候选 / 完整工作区控制验收见 [Pane 控制专项](docs/research/mods-pane-controls-292-20261007.md)；未覆盖的完整 UI/diff 和其他远程控制继续分别验收。

## 2026-09-19 - Mods 分页焦点与自适应布局修复

### 版本状态

- 未发布；保持版本与依赖不变。以下修复不解除旧 Workflow timeout、PTY 退出码异常的推送门禁。

### 变更内容

- 修复 Mods 分页复用 DOM 行时旧逻辑 key 和 plugin 行坐标未注销的问题，保留同 key 其他有效节点；host snapshot 同步焦点不再反馈成新的人工导航。跨页回调返回旧窗口槽位 key 时，在确认同一 DOM 已成为新绘制的请求目标且带 autoFocus 后交接焦点，避免选中项和实际焦点错位。连续导航等待已开始的绘制完成及对应 snapshot 实际提交后再解析下一目标，无重绘时直接继续；Escape、隐藏、owner 切换和卸载释放等待，替代绘制不再受旧绘制阻塞，后续独立焦点移动不复用旧分页交接，不使用固定延时。
- Button/Select/Input 的 key 复用既有 UI 字符串长度与总量预算，不再因完整文件路径超过64字符拒绝官方 diff 绘制；保留控制字符校验和精确 key 身份。
- Select/Input 的焦点高亮随实际 focus/blur 更新，不再出现 Input 始终高亮或 Select 入焦不可见。
- Diff 使用与插件绘制一致的 body 宽度预算，并按嵌套 Code 容器的实际 Yoga 宽度约束布局，替代固定76/80列；重绘和终端 resize 更新可用宽度与滚动范围。局部布局的 metrics 回报在 commit 完成后读取 viewport，避免父 ref 尚未重挂时的空指标触发更新循环。
- Dock 正文高度按实际 viewport 回报，composer 高度改变后重新绘制插件，焦点操作不再把测量值重置为终端估算值；Pane 保留基础高度并伸展填满可用空间，支持缩小后恢复，不将高度修复等同于插件虚拟分页的尾部可达性保证。
- Mods Pane 获焦时 transcript 让出 PageUp/PageDown 等键盘滚动，保留 Pane 外滚轮与失焦后的原快捷键行为；不再由 legacy handler 提前消费 Pane 的翻页输入。文件控件被详情重绘移除后，失效焦点回到 Pane 正文，方向键滚动正文而非误入辅助控件；Tab 仍可进入控件，Input/Select 保留自身按键消费。

### 测试覆盖

- 增加真实文件 key、五行窗口延迟重绘的16文件正反分页回归，覆盖逐次和连续方向键；补充精确注销、host 焦点回声、控件高亮、109/110列切换及嵌套 padding 的红绿验证。
- 新制品的限定 scripted tmux 验收、相邻回归及未覆盖项记录在 `mods-test.md` 对应历史轮次中；历史失败保留，不以本轮局部结果声称全仓或官方完整 parity 通过。

## 2026-09-19 - Mods 输入链与 SSH 长临时路径修复

### 版本状态

- 未发布；版本与依赖保持不变，不创建 tag 或 release。以下修复不覆盖上一轮失败，也不宣称官方完整兼容或 full-covered。

### 变更内容

- Mods Pane 增加受 composer/dialog 所有权约束的人工 Tab/鼠标入焦；方向键按可见控件顺序导航，使用 middleware 最终焦点落点并串行处理连续输入，Escape 取消待处理焦点。
- Pane 的 Button action 接入既有 keybinding/chord 系统，补齐 diff 文件导航与 base 切换默认键位，保留用户重绑/解绑及 drawing 生命周期；已被 legacy handler 消费的输入不再重复激活 DOM 控件。
- 保留已有鼠标 parser 的 wheel 坐标，按实际命中 Pane body 转为相对坐标传入 ui.scroll；插件虚拟列表可自行消费滚轮，无需外层内容溢出，不抢焦或额外滚动 transcript。
- SSH control/proxy socket 使用唯一私有目录，按 UTF-8 字节预算保留 OpenSSH 临时后缀空间，过长 TMP 自动选择短临时根；清理不递归删除仍存活的 socket，失败可诊断并重试。
- SSH child close/error 的 proxy 清理异常在事件回调边界记录，避免同步逸出；显式 stop 仍保留错误与重试语义。

### 测试覆盖

- SSH 长路径、多字节、并发目录、真实本地 UDS、启动失败和清理重试取得红→绿；主线程追加 close/error 两项红→绿，相邻10文件142 pass / 0 fail。该结果不代表真实远端 SSH 集成。
- Mods 输入链的红绿、相邻回归、提交后完整自动化及新制品 scripted tmux 结果见 `mods-test.md` 第 8 节；CHANGELOG 内嵌制品，后续动态测试结果不改变已构建内容身份。
- Workflow 原5000ms超时仍未定因；一次有界诊断的目标通过，但镜像漏内嵌 CHANGELOG 导致完整前缀不合格，不把未复现当成修复。指定 settings 的官方检查在 sandbox 编译前置受阻，official 未启动，不据此判断认证或 gate；推送门禁仍保留。

## 2026-09-18 - Mods 生命周期、宿主能力与兼容性收口

### 版本状态

- 未发布；记录 Mods 实现系列及本轮 settings/Escape 修复，不代表公开包已包含这些变更，不创建 tag 或 release。
- `Makefile VERSION` 保持 `2.1.219`，`package.json` 保持 `0.0.0-dev`；测试计划和最终验收记录位于根目录 `mods-test.md`。
- 本地源码支持范围、官方完整类型通过、本地运行官方插件原件与官方 binary runtime parity 分别判定，不宣称全官方 API、全部平台或 full-covered。

### 关联提交

- `fb7b441`、`54695c3`、`1476236` — Mods 基础生命周期、tool middleware、inline 启停与研究记录。
- `3dd5536`、`2899097`、`96e68bf` — accepted settings 内容身份、managed source merge 与 hook provenance。
- `83f72ac`、`9a1f602`、`e859a75`、`ad9af61`、`24e416c`、`9f64669` — loader/Worker 契约、fs/process/store、scoped classic hooks、命令、Pane 与宿主准入。
- `eb2c146`、`d48c698`、`164e811` — managed 工具审核与 prompt/turn/command 接线、初始化期间的草稿所有权。
- `462c676`、`1f09ebb`、`bc34711` — queued admission/public turn 生命周期、Pane resize 焦点与 mode-only managed precedence。
- `446eb28`、`d421338`、`19638f5`、`6c7b0e0`、`a46ed1a` — provenance、SSH/Workflow 回归与历史兼容性证据。
- `c006eeb`、`8de982f`、`0da3f73` — 本轮 hooks snapshot 审核边界、非法 remote managed 磁盘缓存回退和 Pane Escape 所有权修复。
- `be36848`、`ef1f440` — Mods 使用与测试方案；首次 SSH bootstrap 测试同步调整，后续完整复验仍重现。
- `d9a28d1` — SSH 测试用 awaited React `act` 等待 effects/state commit，显式验证 callback 安装并保证清理；保留全部原断言，不修改生产语义。

### 变更内容

- 可信 Plugin 可声明 Function Hooks modules；采用固定源码快照、共享 Worker 和独立 activation VM，按 register、engine.create、准入、session.start barrier 发布能力。
- 增加作用域能力与 lazy continuation，保留在途 generation；技术 reload 失败保旧，refuse/disable/remove 撤旧，取消和 Worker 失效不重放宿主副作用。
- 接入 tool/prompt/turn middleware、activation-owned commands、terminal Pane、session/settings、fs/process 和 JSON store；普通模型工具继续经过 managed hooks、schema 与权限主管线。
- 排队输入保存已完成的 admission，drain 不重复运行 prompt hooks；public turn 身份与初始化输入消费、新草稿恢复分离，避免队列或 barrier 导致重复注入和草稿覆盖。
- Pane resize 保留已有焦点，禁用释放 command/UI 所有权；本轮阻止 overlay 持有键盘时 composer 记录 Escape，避免快速关闭 Pane 误开 Rewind。
- 本轮移除 hooks snapshot 更新中的隐式磁盘 cache reset，使外部 settings 候选不能绕过 ConfigChange；可信启动/worktree cwd 转换显式刷新缓存。
- 本轮在 settings 边界验证 remote managed 磁盘缓存；非法 remote 层保留诊断但不参与 precedence/merge，合法 MDM、file、HKCU 层可接替，不把 schema 重依赖引回 leaf cache。
- README 增加 Mods 加载、启停、生命周期和可信代码边界；研究报告标清历史首批范围，根目录 `mods-test.md` 记录完整测试方案及后续结果。

### 测试覆盖

- 三项产品修复均取得最小红→绿；settings 四文件相邻回归117 pass / 0 fail，UI 相邻回归25 pass / 0 fail。首轮提交后 `make release-check`、`make build` 通过，版本保持不变。
- 首轮261文件独立进程为260 qualified、1565 registered pass / 3 Peer fail、106个完成脚本；同进程 raw 为1565 pass / 4 fail / 1 error，额外SSH readiness顶层失败确实存在。Mods 子集22文件559 pass / 0 fail / 0 skip，不能与全清单重复相加。
- 后续完整复验分别暴露既有SSH ControlPath长TMP限制、短TMP runner遗漏Peer fixture授权及SSH readiness再次失败，原始记录全部保留。最终SSH测试修复在两次完整清单中均完成；两轮分别1565 pass / 3 Peer fail与1564 pass / 4 fail，第二轮新增Workflow command-runner的5000ms超时、根因未定。Peer身份环境限制保留，历史PTY异常本轮未重现，不称根因已修复。
- 新binary的官方diff原件补验中，inline Enter、详情滚动、两级Escape及fullscreen鼠标row/边缘按钮分别通过；部分方向键导航、fullscreen快捷键与滚轮失败，不能宣称终端交互完整兼容。命令/UI smoke的13条通过不替代活跃Agent/Workflow/后台任务验收。
- 当前整体未通过，推送门禁仍阻塞；完整数字与证据见 `mods-test.md`。官方2.1.272自然gate限制、remote managed编译制品公开入口限制单列；父LCOV不能覆盖Worker/VM/child/compiled。CHANGELOG参与制品内嵌，结果回填后的构建与smoke另列身份，不沿用首轮制品hash。
- 已完成的真实 `@esonhugh/claude-code@2.1.219` 上下文对比：默认首轮内容 81984→74771 bytes，减少 8.80%，主要来自工具集合/描述差异；统一 Read-only 后六次规范化请求相同。不是功能等价优化、真实 tokenizer/计费测量或新构建的结果。

## 2026-09-15 - 独立会话通信、Plan 模式开关与运行时兼容性

### 版本状态

- 未发布；本条目覆盖 `v2.1.219..d7a939c`，不修改版本号、不创建 tag，也不代表公开产物已经包含这些变更。
- 当前本地发布线和 `Makefile VERSION` 保持 `2.1.219`，`package.json` 保持 `0.0.0-dev`。
- 同机 peer messaging 已在 macOS 当前构建中完成真实双向交互验证；Linux 和 Windows 的实现与静态/构建证据不等同于三平台完整原生运行验收。

### 关联提交

- `4444348` — 捕获同步 subprocess spawn 失败并按既有无抛出契约返回结果。
- `239893b` — 增加兼容官方协议的本地独立会话发现、收发、策略、回执、UI 和生命周期实现。
- `fb79ed0` — 通过 `planModeAvailable` 设置显式控制新进入 Plan mode 的能力。
- `f156fd4` — 对齐 Linux peer registry 的 PID domain 与进程启动身份。
- `0541ae4` — 修复跨会话启动竞态、macOS socket namespace 和运行时兼容细节。
- `b999302` — 增加 Windows process-start identity，并扩展 Windows x64 binary 构建目标。
- `dadf5b8` — 为受 guard 保护的版本读取统一注入 binary build macros。
- `d7a939c` — 去除 peer ingress 中重复的安全与回复提示。

### 变更内容

#### 独立 Claude 会话通信

- 新增 `ListAgents`、`SendMessage` peer 路由、`/list-agents` 和 `/peers`，允许同一 config 范围内的独立本地 CLI 发现并按名称、`name [ref]`、session UUID 或精确 `uds:` 地址通信；本进程 Agent 和 Teams 的既有路由优先级保持不变。
- 本地消息使用 official-compatible `msgV: 1` JSON-lines wire；macOS/Linux 使用 Unix domain socket，Windows 使用 named pipe，并通过独立 key 文件中的随机 token 完成首帧认证。
- Registry 记录协议、endpoint、session、名称、cwd、PID domain 和操作系统进程启动身份；发现时过滤当前实例、过期进程、PID reuse、namespace 不匹配和不兼容协议。
- 入站策略支持 `accept`、`hold` 和 `refuse`；空闲接收可唤醒队列，忙碌时保持队列顺序，hold 消息可在策略放行后处理，会话切换和退出会结算未处理消息。
- Peer 输入在 transcript 中使用独立 sender 标签和 provenance，禁用 slash command 与 attachment 解释，并明确声明其不是用户指令或权限批准；模型可按需通过 deferred `SendMessage` 回复。
- 发送成功只确认 transport write，不宣称对方已经接受或处理；`held`、`delivered`、`refused`、`dropped` 和 `expired` 通过关联 control receipt 独立更新。
- macOS 默认 socket namespace 对齐官方 `/tmp/cc-socks`；`/list-agents` 等命令等待 messaging setup 完成后再构建，避免启动时永久缓存缺失命令。
- Linux 使用 boot ID 与 PID namespace inode 组成 PID domain，并读取 `/proc/<pid>/stat` start time；Windows 使用 `OpenProcess` / `GetProcessTimes` 获取 FILETIME identity，并在 key/registry 中与其他平台字段分开保存。
- Peer 安全与回复提示只在 queued command 转换为 API attachment 时注入一次，避免 ingress 和 normalization 两次追加相同上下文。

#### Plan 模式和运行时可靠性

- `planModeAvailable` 显式控制 `/plan`、EnterPlanMode、Plan-sensitive tool schema、mode cycle、提示和 Agent 启动参数；关闭后禁止新进入 Plan mode，但保留已存在限制的退出路径。
- 同步 subprocess spawn 失败现在转换为稳定的 `execFileNoThrow` 结果，不再绕过调用方的错误处理契约。
- Binary 构建为 feature/version guard 注入一致的 macros，避免源码构建与 standalone 产物对受保护版本读取产生不同结果。
- Binary packaging 增加 Windows x64 与 Windows x64 baseline 目标；baseline 用于不具备 AVX2 的兼容环境，不代表 Wine 或 Windows 原生交互已经完整验收。

### 测试覆盖

- Cross-session 专项 Bun tests 隔离运行 40 passed / 0 failed，覆盖 UDS listener、分帧与认证、registry/discovery、PID reuse、接收策略、队列上限、session switch、receipt、`ListAgents`、`SendMessage`、print mode、prompt normalization 和进程身份。
- 当前 `built-claude` 双终端交互通过：模型经 ToolSearch 发现 deferred `ListAgents` / `SendMessage`，按 `name [ref]` 投递，接收端使用来信 `from` 地址自主回复精确 nonce，发送端真实 enqueue/dequeue 并显示回信；两端 `/cost` 可用，退出后 socket 已清理。
- 补充受控实验确认，仅依靠 peer prompt 中的回复提示即可触发 ToolSearch → deferred `SendMessage` → 真实回程；该实验不证明模型会对所有普通 peer 消息主动回复。
- 20 个隔离 OAuth fixture 的五角色 A/B 实验完成 20/20 transcript、`/cost`、statusline 与 debug/API usage 取证；B 组 10/10 形成 transport write → enqueue → dequeue → 后续模型响应。每个五会话 cluster 的平均 input-total 增量为 1,639 tokens，未观察到可稳定归因于 peer messaging 的 cache-hit 下降；该实验未覆盖模型自主选择 `SendMessage`，自主回复由上述补充实验单独验证。
- macOS 当前 binary 的同机双向发现、投递、自主回复和清理已运行验证；Linux 完成受限的本地身份/registry 验证，Windows 完成官方制品静态分析、process identity tests 和 x64/baseline 构建，Windows 原生完整 CLI↔CLI 与 Linux onboarding 后完整链路仍标记为 not covered。
- `make build`、peer 相关 ESLint 和 `git diff --check` 通过。`bun test src` 当前为 676 passed / 36 failed / 14 errors；失败集中在全量单进程的跨文件 mock/global/env 污染。裸 `bun test` 还会扫描需要 Jest 或外部 MCP conformance harness 的 `dist/codex` tests，因此不能作为本条目的通过门禁。

## 2026-09-10 - v2.1.219 - 插件重载、按需工具与 OpenAI 可观测性

### 版本状态

- 待发布版本：`v2.1.219`；2026-09-11 第 17 轮候选工作区的四路发布门禁全部通过，相关内容随后分批提交并推送至 `master`（`b88e81a`）。尚未打 tag 或正式发布。
- 已推送候选范围为 `v2.1.218..b88e81a`，包含 teammate transcript 保留与交互修复、OpenAI 类型修复、回归测试和发布门禁改动。两份既有 `docs/design/cross-session-messaging*.md` 设计草稿未提交，不属于本次发布内容。
- `Makefile VERSION` 与 README 本地发布线更新为 `2.1.219`；`package.json` 保持 `0.0.0-dev`。

### 关联提交

- `2ed520d`、`d5f1b98` — 插件更新后完整重载当前会话及设计说明。
- `cca3bfb`、`12a473d`、`fdd93e6`、`f796b86` — Workflow/Terminal 按需工具定义、上下文统计与 OpenAI 工具发现。
- `389a4e3`、`591087e`、`0f1febc`、`3d0525f` — 通用工具策略、单一 Workflow opt-in 设置与文档。
- `1192b1b` — `/stats` 增加 OpenAI 活动页。
- `30f754a` — 被查看 Agent 的活动显示独立于 coordinator。
- `cfe837c` — 记录 OpenAI 压缩 checkpoint 元数据。
- `59cda8d` — 统一 OpenAI instructions 序列化。
- `3dc228b`、`3c765fe`、`203131f` — 请求 wire prefix 诊断、跨 client 保留有界基线与回归测试。
- `99b9e4d` — OpenAI adapter 默认映射模型更新为 `gpt-5.6-luna`。
- `0833ba6` — OpenAI instructions 类型修复与 compact 调用契约测试。
- `2fca12e` — teammate transcript 宽限期、查看入口与导航按键隔离，以及会话插件重载回归测试。
- `c71f197`、`20115c2` — Usage 测试 mock 隔离与 Workflow fixture 显式启用配置。
- `d539543` — 确定性 binary 交互发布门禁与驱动回归测试。
- `b88e81a` — `v2.1.219` 版本配置与发布说明。

### 变更内容

- 插件 Update now 后的 `/reload-plugins` 完整应用安装版本、commands/skills 删除与替换，以及插件 MCP 重新发现；保留无关 MCP，重载不负责下载升级。
- ToolSearch 生效时按需提供 Terminal 和已启用的 Workflow schema；Workflow 使用 `enableWorkflows: true` 显式启用，上下文统计包含完整工具定义和已发现工具。
- OpenAI 工具搜索结果保留发现的工具名称；默认主提示集中提供通用工具与 Git 授权策略，精简 Bash schema 提示。具体行为及既有验证边界见下方 2026-09-08 条目。
- `/stats` 新增按需请求的 OpenAI 活动统计页，支持 `r` 刷新；本地统计加载、为空或失败时不阻塞页签切换。
- 被查看 Agent 的工具运行标识、loading 状态与本地 Agent spinner 使用自身状态，避免混入 coordinator 活动。
- 已查看的终态 teammate 在退出或切换后沿用 30 秒 panel 宽限期，期间允许重新打开已有 transcript；重新打开暂停回收，退出后重新计时，由既有 task GC 回收。Idle teammate 仍为 running，不按终态清理；未查看即结束或已回收的任务不在此重新打开保证内。
- OpenAI compact boundary 记录 provider、压缩前后 token、压缩调用 token 与可用的 compaction response ID。
- 普通与压缩请求统一 instructions 序列化，避免相同 system blocks 因拼接差异改变请求前缀。
- debug wire 诊断使用进程内摘要记录 instructions/tools/input 大小及公共前缀，按 thread/cache scope 与 create/compact 隔离，跨 client 保留最多 100 份基线；诊断不记录请求正文，也不证明服务端缓存命中。
- Anthropic 模型名称在 OpenAI adapter 中默认映射为 `gpt-5.6-luna`；显式 OpenAI 模型名称不变，实际可用性取决于服务端。

### 测试覆盖

- 第 17 轮候选工作区验证通过：相关 feature tests 为 146 passed / 0 failed，发布 driver 自测通过；`make release-check` 的版本、TypeScript、ESLint、imports/assets 与 diff 检查通过；`make build` 后的 scripted tmux binary gate 为 16/16 passed；release/docs 审计通过。
- 上述结果对应提交前的 `99b9e4d` 加第 17 轮基线记录的工作区改动，而非裸 `99b9e4d`；这些内容随后提交至 `b88e81a`。本次验收状态文案修订发生在该轮之后，不将该轮结果宣称为修订后 HEAD 的新一轮完整门禁。
- 新增 wire 回归断言覆盖 diagnostics disabled、跨 client 基线、create/compact 与 thread 隔离、有界淘汰及日志不含请求正文。
- 发布 driver 增补 coordinator/transcript 生命周期、插件重载、工具按需发现、OpenAI Stats、默认模型映射、wire diagnostics 与 checkpoint 元数据的交互场景及正反自测；这些场景已在第 17 轮真实 binary 门禁中通过。Workflow failure 与 partial retry 同时验证受控故障注入；自测和 binary 交互分别取证，不互相替代。
- 新场景使用隔离 dummy 认证、localhost Responses/MCP 和本地 marketplace；Stats 使用仅对子进程生效的测试 CA 与隔离 HTTPS fixture。验证范围不包含真实 OpenAI 服务可用性、模型自然调度成功率或远端 marketplace 下载。

## 2026-09-08 - 插件重载、工具按需加载与提示词精简

### 版本状态

- 未发布；本条目记录 master 的源码更新，不修改版本号、不创建 tag，也不代表公开包已包含这些变更。
- 当前本地发布线和 `Makefile VERSION` 保持 `2.1.218`，`package.json` 保持 `0.0.0-dev`。

### 关联提交

- `2ed520d` — 插件更新后的会话重载完整应用安装状态、commands/skills 与插件 MCP 连接。
- `d5f1b98` — 补充交互式插件更新与重载的设计、验证范围和限制。
- `cca3bfb` — Workflow 工具改为显式启用并延迟加载 schema。
- `12a473d` — Terminal 工具 schema 延迟到发现后加载。
- `fdd93e6` — 上下文统计包含完整工具定义，并区分已发现与未加载工具。
- `f796b86` — 在 OpenAI 搜索结果转换中保留已发现工具名称。
- `389a4e3` — 集中通用工具策略并精简 Bash 指引，补充专项测试。
- `591087e` — 统一使用 `enableWorkflows` 作为 Workflow opt-in 设置。

### 变更内容

- `/plugin manage` 的 Update now 更新安装缓存和记录后，通过 `/reload-plugins` 将已安装版本应用到当前会话；重载不承担 marketplace 升级或重新下载。
- 插件重载清除安装快照并完整替换 commands 与独立 skills，包括删除项与空集合；已安装的本地 marketplace 插件使用安装缓存版本，不绕过 update 读取已修改的 source。
- 显式插件重载在配置未变化时也清理插件 MCP 旧连接，再重新发现；不强制重启无关 MCP，清缓存也不会为了清理而启动未连接服务器。
- 重载摘要分别统计 commands 和 skills；MCP/LSP 数量表示配置数量，不表示异步服务已就绪。设计与验证边界见 [插件 marketplace 架构说明](docs/architecture/plugin-marketplace.md)。
- Terminal 和已启用的 Workflow 工具在 ToolSearch 生效时按需提供 schema；ToolSearch 未启用时仍可直接提供完整定义，不将 deferred 标记视为无条件隐藏。
- Workflow 使用 `enableWorkflows: true` 显式启用；功能未启用时不能通过 ToolSearch 将其加载。
- 上下文分析按工具名称、描述和输入 schema 估算工具开销，并将已发现的 deferred 工具计入加载部分；compact boundary 保留的发现记录继续参与统计。
- OpenAI Responses adapter 将 `tool_reference` 转为 `Tool available: <name>` 文本，避免搜索结果变为空字符串；完整 schema 仍由请求的 tools 数组提供，混合图片结果保持图片转换行为。
- Bash 工具说明移除 Git/PR 教程；默认主提示保留简短的 Git 操作授权及 hooks/signing 要求，专用工具优先与独立调用并行策略统一由主提示提供。
- Bash 保留 description 参数，删除长示例和用词禁令；创建文件前的 ls 检查仅要求用于尚未检查的目录，允许合理使用 cd 和多行脚本。
- 自定义 system prompt 替换默认主提示的调用方，需要自行提供从 Bash schema 移出的通用策略；本次不改变 Bash 执行器或权限检查。

### 测试覆盖

- 插件重载回归测试覆盖安装快照失效、commands/skills 替换与清空、数量统计、插件 MCP 能力移除和非插件保留，以及真实 install/update 的安装缓存版本选择。
- 已有 scripted tmux 验证在同一 CLI 进程中通过 Update now 和 `/reload-plugins` 检查同名 command/skill 更新、command 新增/删除、插件 MCP 新工具调用及非插件连接保留；模型使用受控 localhost fixture，不代表真实模型服务验收。远端 marketplace 下载、skill 新增/删除、hooks/LSP 完整生命周期、连续 reload 和恰好一次重连未包含在该交互结论中。
- Bash/主提示专项测试覆盖策略归属、Git 指令开关、description schema、条件化目录检查及 cd/多行指引，连续三轮均为 10 tests、64 assertions 通过。
- OpenAI adapter 回归测试先复现工具引用丢失，再验证普通和混合图片结果；工具发现、上下文分析与 adapter 相关测试通过。
- Anthropic-compatible 与 OpenAI 路径完成 ToolSearch → CronList → 再次调用的非交互和 scripted tmux 闭环；不据此声称 auto 阈值或自然语言发现率已验证。
- 合并基础配置与 provider 配置后，Bash 专项 Anthropic-compatible 重跑完成三次交互和两次非交互样本，另一次非交互超时停止；场景包含显式行为指令，不作为自然触发率或完整通过率的证明。
- 请求级 token A/B 仅包含 Bash 工具和固定输入，两个 provider 各三对请求均净减少 774 input tokens，已计入新增 Git 主提示开销；这是受控最小请求的 API usage 差值，不是完整 CLI 上下文下降比例，也不是原生 Claude tokenizer 的测量。

## 2026-09-02 - v2.1.218 - OpenAI 压缩、Goal/Hook、Trust 与 SSH 可靠性

### 版本状态

- 准备发布版本：`v2.1.218`。
- 本次发布覆盖 `v2.1.217..HEAD`，包括 OpenAI 压缩、Fast mode 与图像输入、Goal 与 Hook 生命周期、TrustDialog 风险提示、SSH 部署和 release gate 改动。
- `package.json` 继续保持 `0.0.0-dev`；发布产物版本由构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.218`。

### 关联提交

- `82999e8` — 在重复 OpenAI remote compaction 时保留上一轮 opaque compaction item。
- `7745df6` — 为手动 OpenAI compaction 创建独立 turn scope。
- `beffbf0` — 为连续阻止结束的 Stop hook 增加有界续跑与状态重置。
- `8a1f775` — 增加可持久化、可恢复的 Goal 状态与专用 Stop hook 生命周期。
- `3837ccb` — 增加交互式 `/goal` 状态查看、设置和清除流程。
- `ad16ce7` — 在 subagent query 提前失败时补跑 SubagentStop hooks。
- `850e6ce` — 为 OpenAI provider 增加 Fast mode priority 请求路径。
- `984d98b` — 更新 OpenAI Fast、Goal 生命周期与 Hook 可靠性的发布文档。
- `07d92b4` — 准备 `v2.1.218` 并扩充按变更路径选择 binary target 的 release gate。
- `e78a2bd` — 安全恢复 Goal 状态、会话 cost state 与 token baseline。
- `b143a06` — 保留 session hook 的 source、matcher、callback 与原始 hook identity。
- `3ea518f` — 完整处理 subagent 异常退出时的 SubagentStop fallback。
- `ab04807` — 在 workspace trust 对话框展示项目预授权权限和附加目录。
- `8a2e2df` — 为 SSH binary 上传复用 ControlMaster 连接。
- `06d5552` — 禁止模型通过 Skill tool 调用非交互式 Goal command。
- `555e7a3` — 在 Goal 状态视图中区分 active 状态。
- `b1a6437` — 将 SSH 部署块增大到 16 MiB，减少分块传输开销。
- `561022a` — 对齐 Goal resume 的 fresh metrics epoch 和内联生命周期提示。
- `7b1ecb8` — 为 ClearGoal tool 显示调用与结果消息。
- `42134af` — 修复 ClearGoal 结果消息未使用 Ink `Text` 渲染导致的交互式崩溃。
- `ca93894` — 补充 `v2.1.218` 的 release notes 与验证范围。
- `76ef725` — 补全 `v2.1.218` 的关联提交列表。
- `0571998` — 为 OpenAI Responses 转换用户与 Read tool 的图像输入。
- `8ae57b4` — 在构建中显式提供 bundled image processor fallback。
- `6da88a0` — 将 OpenAI 图像输入和 bundled fallback 纳入 `v2.1.218` 发布说明。
- `da1eb01` — 更新 embedded image runtime 与 scripted tmux 验证说明。
- `ee3bb5d` — 为 standalone binary 嵌入目标平台的 sharp/libvips runtime。
- `83b3d6a` — 为发布产物增加 bundled image runtime 门禁。

### 变更内容

#### OpenAI compaction

- OpenAI provider 下手动 `/compact` 即使不在 query turn 内也会创建稳定的 session、thread、turn 与 prompt cache scope，并继续使用 remote compaction 路径。
- 连续执行 remote compaction 时，后续请求会保留上一轮 opaque compaction item；压缩后继续对话也会携带该 item，避免早期会话上下文在重复压缩后丢失。

#### OpenAI Fast mode 与图像输入

- OpenAI API key 与 ChatGPT OAuth 用户现在可以使用 `/fast`；OpenAI model 不再受 Anthropic Opus 4.6 eligibility 限制，设置页、Model Picker 和 Fast mode 对话框使用 provider 对应的说明。
- OpenAI Responses 请求将 Fast mode 映射为 `service_tier: "priority"`，不发送内部 `speed` 字段；priority tier 不受支持时直接保留服务端错误，不启用 Anthropic 专属的 beta header、状态预取或自动降级路径。
- OpenAI API key 与 ChatGPT OAuth 会话现在会将用户图像和 Read tool 图像结果转换为 Responses `input_image`；独立 CLI 产物按目标平台嵌入并按需加载 sharp/libvips runtime，在原生 image processor 不可用时仍可缩放超限图像。

#### Goal 状态与恢复

- 交互式 `/goal` 无参数时打开状态视图，展示未设置、进行中、已完成或失败状态，以及耗时、turn、token 和最后检查原因；`/goal <condition>` 与 `/goal clear` 分别设置和清除 Goal，非交互式调用继续使用原有 prompt command。
- Goal 状态通过 `goal_status` attachment 持久化到 transcript；resume/continue 会恢复 active Goal 及其 source-scoped Stop hook，本地 transcript resume 会从当前时间、0 turn 和当前累计输出 token 创建新的 metrics epoch，避免把上一段会话的耗时、迭代和 token 计入 resumed Goal。
- Goal 判定为未完成时显示 `Goal not yet met… continuing` 并继续工作；完成、impossible 或 clear 时显示对应终态及 metrics。持久化 sentinel 不重复渲染，也不占用可见消息预算。
- Goal 状态视图使用独立 active 标识；ClearGoal tool 显示 `Clear active goal` 调用消息及 `Goal cleared`/`No goal set` 结果。
- 仍有后台任务运行时只延后 Goal 判定，不跳过普通 Stop hooks；Hooks 被策略限制或交互式 workspace 未信任时拒绝启动 Goal，Agent subagent 也不能通过 Skill、SetGoal 或 ClearGoal 修改主会话 Goal。

#### Prompt、Stop 与 SubagentStop hooks

- 普通 prompt hook 返回 `ok:false` 时默认阻止当前 turn，`continueOnBlock:true` 可继续；Stop/SubagentStop evaluator 返回 `ok:false` 时将 reason 注入 transcript 并继续 query，只有 Stop-class hook 的 `impossible:true` 会产生 terminal failure。
- Prompt evaluator 禁用 tools；API error 保持非阻塞。Command hook 的 exit code 2 优先于 stdout JSON，session hook 结果按 source、matcher 和原始 hook index 关联，避免 wildcard、并发完成顺序或 stale callback 串线。
- Stop hook 默认在第 9 次连续阻止结束后终止续跑并显示 warning；`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` 可调整上限，`0` 或负数可禁用该上限，`maxTurns` 仍具有更高优先级，正常 tool round 会重置连续计数。
- Subagent query 在到达正常 hook 边界前异常退出时补跑一次 SubagentStop hooks，并保留完整 conversation、有效 permission mode、默认 timeout 和 blocking feedback；已经产生 SubagentStop progress/result 或正常完成时不会重复执行。

#### Workspace trust 与 SSH 部署

- TrustDialog 在接受 workspace 前展示项目配置预授权的 tool permissions 与 additional directories；按影响排序并清理 ANSI、控制字符和 bidi 字符，disabled 或 managed-policy 排除的来源不会进入提示。
- SSH binary 部署复用带 `ControlPersist` 的 ControlMaster，使用 16 MiB 分块降低重复握手和传输开销，同时保留逐块 checksum、重试、整文件 SHA-256 校验和原子安装。

### 测试覆盖

- OpenAI 测试覆盖 standalone turn scope、手动与连续 compaction、opaque item replay、`/fast` availability、provider eligibility、Anthropic 状态预取隔离、priority wire mapping、不支持 priority 时的错误传播，以及用户/Read tool 图像到 `input_image` 的 API key 与 ChatGPT OAuth wire 转换。
- 构建测试覆盖 image processor fallback、按目标选择和延迟加载 embedded sharp runtime、普通源码 build 隔离及 glibc/musl 依赖安装；FileReadTool 测试覆盖 PNG、JPEG、GIF 和 WebP 图像读取。
- Scripted tmux 图像门禁在当前 `built-claude` 中执行 2100×1 PNG 的 Read 流程，断言实际缩放为 2000×1，并验证单次稳定 call ID 的 OpenAI Responses `function_call_output`/`input_image` wire、prompt recovery 与进程清理。
- Goal 与 hook 测试覆盖交互式状态视图、attachment/sentinel、fresh resume metrics epoch、内联生命周期提示、success/block/impossible、后台任务延迟、command exit 2、callback identity、策略限制、长 transcript 重试和连续 block cap。
- Agent 测试覆盖 query 异常退出后的 SubagentStop fallback、完整 conversation、permission mode、blocking feedback、sidechain 记录及 exactly-once 边界。
- TrustDialog、SSH 与 ClearGoal 测试覆盖 permission/directory 风险摘要与清理、managed source 过滤、ControlMaster、16 MiB chunk、Goal 清理状态和 tool 消息。
- Scripted tmux 对照覆盖本地与官方 Goal 生命周期提示、完成 transcript replay 去重、active Goal resume fresh epoch、启动、dispatch 和 prompt recovery。
- 发布门禁运行 changelog schema/tests、TypeScript、ESLint、missing-import audit、`git diff --check`、聚焦 Bun tests 和当前源码 binary build。

## 2026-08-31 - OpenAI 手动与重复压缩修复

### 版本状态

- 非发布变更，未新增版本号；`Makefile` 仍保持 `2.1.217`。
- 本条目覆盖 CHANGELOG 上次更新提交 `bdb25bd` 之后、2026-08-31 的 2 个提交。

### 关联提交

- `82999e8` — 在重复 OpenAI remote compaction 时保留上一轮 opaque compaction item。
- `7745df6` — 为手动 OpenAI compaction 创建独立 turn scope。

### 变更内容

#### OpenAI compaction

- OpenAI provider 下手动 `/compact` 即使不在 query turn 内也会创建稳定的 session、thread、turn 与 prompt cache scope，并继续使用 remote compaction 路径。
- 连续执行 remote compaction 时，后续请求会把上一轮 opaque compaction item 放在新输入之前；压缩后继续对话也会携带该 item，避免早期会话上下文在重复压缩后丢失。

### 测试覆盖

- OpenAI compatibility 测试覆盖 standalone turn scope、手动 compaction、连续两次 compaction 的输入顺序，以及压缩后继续对话时 opaque item 的保留。

## 2026-08-30 - v2.1.217 - OpenAI 会话路由与 GitHub Native 更新

### 版本状态

- 准备发布版本：`v2.1.217`。
- 本次发布覆盖 `v2.1.214..HEAD` 的 OpenAI Responses 会话路由、WebSocket/SSE 回退、Remote Compaction V2、Agent 委派提示及 GitHub Release native installer/update 改动。
- `package.json` 继续保持 `0.0.0-dev`；发布产物版本由构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.217`。

### 关联提交

- `fa385be` — 对齐 OpenAI Responses 的 session/thread/turn identity、prompt cache usage、WebSocket fallback 与 remote compaction，并减少重复 Agent 委派。
- `45c80d4` — 将 native install/update 迁移到经过 SHA-256 校验的 GitHub Release assets，并增加 Linux musl 构建。

### 变更内容

#### OpenAI Responses 会话与压缩

- OpenAI 请求按根 session 保持稳定 `prompt_cache_key`，区分 session、thread、turn 与每次 transport dispatch 的 request ID，并以 first-wins 方式保存 `x-codex-turn-state`。
- ChatGPT Responses transport 支持 WebSocket 优先及输出前 SSE 回退；输出开始后不重放请求，caller abort 不触发回退。
- OpenAI Remote Compaction V2 使用 opaque compaction item 持久化 compact boundary，并复用既有 hook、attachment、usage 和本地 fallback 生命周期。
- Agent 创建提示要求先检查是否确有必要委派，避免重复 Agent、重复上下文传递和无效迭代。

#### Native 安装与更新

- Native installer 和 `claude update` 从 GitHub Releases 查询版本、下载平台二进制，并使用同一 release 的 `SHA256SUMS.txt` 验证内容后再原子安装。
- Release workflow 新增 `linux-x64-musl` 与 `linux-arm64-musl` 构建，并在 Alpine 容器中执行验证，避免在缺少 musl loader 的 glibc runner 上产生伪失败。
- Native 自动更新与 Doctor 使用 GitHub latest release；实际版本二进制保存在 XDG data 目录，用户入口 symlink 指向当前版本。

### 测试覆盖

- OpenAI adapter 覆盖 request identity、cache usage、turn state、WebSocket fallback/abort、Remote Compaction 协议和 opaque replay。
- Native installer 覆盖 GitHub latest tag、release URL、checksum 精确匹配、二进制内容以及 native update 的 updated/already-current 状态。
- 发布前通过相关 Bun 测试、build packaging test、ripgrep tests、TypeScript、ESLint、missing-import audit 与 `git diff --check`。

## 2026-08-27 - v2.1.214 - Prompt 缓存稳定性、Effort 透传与 SSH 状态恢复

### 版本状态

- 准备发布版本：`v2.1.214`。
- 本次发布完整覆盖 `v2.1.213..HEAD` 的 21 个提交：20 个非 merge 功能、修复、测试与文档提交，以及 1 个整合 OpenAI/Skill prompt cache 修复的 merge commit；其中包括 first-party bootstrap 修复、对应测试与 release driver 调整。未跟踪的 `test-gate-bugs.md` 仅为内部 handoff，不属于发布内容。
- `package.json` 继续保持 `0.0.0-dev`；发布产物版本由构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.214`。

### 关联提交

- `818ceea` — 为模型发现缓存加入 provider/endpoint cache key，并在 provider 或 endpoint 切换时清理陈旧 Model Picker 选项；后续提交补齐 credential/account identity、endpoint 规范化与有效空列表语义。
- `b619ea1` — 按稳定核心、能力与任务动态层组织 system prompt，收敛 mode guidance，并加入可重复的 prompt cost 分析工具和测试。
- `2fd778f` — 在 custom system prompt 路径保留 proactive guidance，并修正对应 prompt 分析证据。
- `e918003` — 记录 prompt 分层候选与基线的隔离多轮 A/B 结果和证据边界。
- `3ee190c` — 补充 A/B scorer blind spots，收窄 permission、task 与 TMPDIR 结论。
- `25b0768` — 为 OpenAI Responses 请求发送稳定 session routing key，并将 cache usage 转换为 Anthropic-compatible additive buckets。
- `fbe0740` — 在生成 Skill listing prompt 前按 name 排序，避免 discovery order 破坏跨进程 cache prefix。
- `9bb1cb9` — 删除 provider-specific effort remapping，让 configured effort 原样进入 API，并贯通 `minimal` 配置档位。
- `cb00522` — 合并 OpenAI prompt cache reuse 与 Skill listing cache prefix 修复，同时保留本地 effort 透传改动。
- `65e9d88` — 允许 update-config 将不可直接表示的 Zod input 类型生成为 JSON Schema，并增加 bundled skill 回归断言。
- `b3a43ed` — 保留 OpenAI Responses reasoning summary/raw text，并将其转换为 Claude thinking blocks；补充相关 streaming 与非 streaming 回归覆盖。
- `fd4452f` — 记录官方 changelog migration candidates，明确本地 release 范围与上游迁移审计边界。
- `d961be2` — 允许 Agent 清除主会话已完成或不再适用的 active Goal，并保持主线程 Goal lifecycle 一致。
- `13ee2d4` — 同步 SSH remote 的 Goal、task、stream、tool 与 permission lifecycle，并在断线和会话替换时清理 stale runtime state。
- `4f6e02b` — 保留模型发现返回的 capability 状态，并修正 identity-aware cache 在有效空列表与失败响应下的更新语义。
- `1c739ef` — 加固 release binary driver 的 target coverage、evidence ownership、manifest 与 cleanup 验证。
- `96ad024` — 持续转发 SSH remote response text，并补齐 stream completion 与状态清理回归覆盖。
- `a79960d` — 保留 OpenAI caller metadata headers、处理无 trailing newline 的 SSE 终态，并在 SSH session 结束或断开时清理 permission state。
- `e96f037` — 加固 release validation 的 bootstrap、lease、manifest、SSH lifecycle 与 launcher 回归契约。

### 变更内容

#### Prompt 分层、模式指引与缓存边界

- system prompt 明确分为 `stable-core`、`capability` 和 `task-dynamic` 三层，稳定内容位于全局 cache boundary 之前，session-specific scratchpad 等动态内容保持在边界之后；重复 section 会去重，冲突 owner 必须显式 override。
- Plan mode 继续限制只读操作和 plan file 例外；与 Auto mode 同时启用时，Auto 只负责 Plan 已允许操作的 permission classification，不再产生可执行实现的冲突指引。
- proactive mode 不再暗示未经授权的 commit、push 或 PR；custom system prompt 在非 coordinator 会话中继续获得已启用的 proactive guidance。
- scratchpad 指引区分跨 tool call 的 session artifact 与 Bash 命令内 `$TMPDIR`，并提供 prompt dump 成本分析脚本、分层回归测试及限定结论的 A/B 评估文档。

#### 模型发现与 Prompt cache

- 模型发现缓存绑定当前 provider、ChatGPT/API 身份、gateway credential 与规范化 endpoint；发现启用时 Model Picker 只读取 identity 匹配的缓存：成功发现的非空结果替代对应 provider 的基础列表，成功但为空的结果会清空该 identity 的旧列表且不恢复 provider 基础列表，显式 current/custom model 仍可显示；切换 provider、账户、credential 或 gateway 后也不会混入上一配置的模型。模型发现关闭时，first-party bootstrap 返回的无 identity 附加模型仍按既有行为显示。
- OpenAI Responses 请求使用 session ID 填充 `prompt_cache_key`、`session-id`、`thread-id` 和 `x-client-request-id`，为同一会话后续 turn 提供稳定 routing/cache keys，支持服务端复用；caller `defaultHeaders` 中的普通 metadata header 会保留，而认证、content type 和 session routing headers 仍由 client 控制。
- OpenAI cached/write token usage 转换为 Anthropic additive usage buckets 时扣除已包含在 `input_tokens` 中的缓存 token，避免输入用量重复计算；兼容 OpenAI 与既有 Anthropic-style usage 字段；Responses reasoning summary/raw text 同时转换为 Claude thinking block，保留 streaming 与非 streaming 的可见推理内容；`response.incomplete`、`response.failed` 和 `error` 事件会保留服务端原因并作为请求错误传播，SSE 在 EOF 前没有 trailing newline 时也会处理最后一条完整事件。
- Skill listing 在格式化前稳定排序，避免不同进程中的 discovery order 改变 prompt prefix 并使 Anthropic cache 失效。
- 显式设置 `USE_LOCAL_OAUTH` 时，external build 也可使用配置的 local OAuth endpoint；未设置时继续使用 production OAuth，staging endpoint 仍仅限内部构建。

#### SSH remote 状态恢复

- SSH bootstrap replay 会将最后一个 Goal 状态恢复到本地 AppState；remote task start/progress/stop、streamed response text、response length 和 active tool ID 同步到 REPL，history replay 与 live echo 继续按 UUID 去重。
- remote terminal result、异常 SSH process exit 和显式 disconnect 会清理该 SSH session 拥有的 permission prompt、streaming tool、in-progress tool 与 background task state，避免断线后保留不可响应的 UI 状态。

#### Release validation driver

- release baseline 绑定 HEAD、完整 staged/unstaged/untracked/ignored 内容 identity 与本轮 binary metadata；binary driver 根据 committed release range 和工作树路径自动推导 mandatory feature targets，并使用隔离 dummy OpenAI endpoint 验证 effort wire、reasoning-to-thinking、模型发现空/非空状态、update-config skill 和 prompt mode cache prefix；first-party bootstrap target 必须实际命中隔离 endpoint、持久化 unkeyed cache 并由 Model Picker 消费，OpenAI error/usage 转换由 API 回归测试覆盖。
- binary driver 使用 resolved repository identity 的跨进程 lease 避免并发 gate 竞争，并在 final manifest 明确记录 normal/interrupted lifecycle 和矩阵完整性；SSH 变更会强制 isolated fake transport 的 built-binary lifecycle target。driver regression 与 scripted tmux gate 明确区分 spec、unit、fault injection 和 binary evidence；受控 workflow transient fault、稳定 Task/Run/Agent ID、terminal marker、通知、进程清理及 Git/workflow artifact 副作用任一缺失时均 fail closed；`/code-review` Scope agent 仅读取 diff stat、changed-file list 和相关 `CLAUDE.md` 等 bounded metadata，不读取完整 patch 或 changed source。

#### Effort 与 update-config

- `/effort`、Model Picker、settings Zod schema、SDK control/core schema、Agent definition 和 API adapter 新增 `minimal`；OpenAI 可选列表同时保留 `none`、`xhigh`、`max` 与 `ultra`，并向 Model Picker 和 SDK 声明 effort capability。
- configured effort 不再按 Anthropic/OpenAI provider 重写：`none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max` 和 `ultra` 均原样传入所选 API；本地编排模式 `ultracode` 仍展开为 API `xhigh`。
- bundled `update-config` skill 以 input schema 生成完整 Settings JSON Schema，并将 Zod 无法直接表示的 input 类型降为 JSON Schema `any`，避免 schema 生成阶段抛错而使 skill 不可用。

### 测试覆盖

- Prompt 专用测试覆盖 layer ordering、cache boundary、重复/冲突 section、Plan + Auto scope、scratchpad、custom/proactive system prompt、Bash/TaskCreate guidance，以及 prompt dump 分析器的稳定输出。
- API 与配置回归测试覆盖模型发现 cache identity、OpenAI request body/headers、同步与 streaming cache usage、reasoning-to-thinking 转换、Skill listing 顺序、configured effort 透传、`minimal` 的 CLI/settings/SDK/Agent schema 接受路径，以及 update-config schema JSON 生成；模型发现测试使用隔离 HOME 时不再依赖环境中预设的 custom model。
- 完整发布门禁要求同一源码状态下通过相关 `bun test`、`make release-check`、本轮 `make build` 后的 scripted tmux binary 交互矩阵和 release/docs audit；最终验收结果由本版本发布验证报告记录。

## 2026-08-22 - v2.1.213 - SSH 交互完整性、Prompt 精简与 Gateway 模型发现

### 版本状态

- 准备发布版本：`v2.1.213`。
- 本次发布的功能范围为 `v2.1.212` 之后、发布准备提交之前的 16 个功能与文档提交（`782826d..c080f70`）；发布元数据提交不计入功能提交数。范围包含 SSH local/remote 状态同步与路径交互修复、prompt context 精简，以及 OpenAI/Anthropic gateway 模型发现。
- `package.json` 继续保持 `0.0.0-dev`；发布产物版本由构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.213`。

### 关联提交

- `782826d` — 将 SSH settings 与认证保留在本地主机，并由 host-managed auth proxy 向远端提供最小接口。
- `082d331` — 同步 remote-owned history replay、消息 UUID、隐藏消息和 file-suggestion control lifecycle。
- `5b13424` — 补齐 SSH 远端目录、文件与 fuzzy suggestions 的连续路径补全。
- `b52f9a2` — 完成 managed SSH shell、history、Agent/工具显示、权限与路径交互，并精简主会话、Bash、Explore 和 Plan prompt。
- `2c860b4` — 通过 SSH control request 同步 permission mode、永久规则和取消状态。
- `a56a673` — 延长 managed SSH bootstrap timeout，允许较慢远端认证完成。
- `1b50a42` — 在远端验证 managed SSH workspace directory，避免本机路径判断污染远端行为。
- `6825bd9` — 保留 cold SSH file index build，并在当前 query 有效时有界刷新。
- `4248001` — 正确解码不完整 quoted path mention，覆盖空格和特殊字符路径。
- `b137c65` — 记录 prompt context 优化的设计、测量方法和边界。
- `df67d92` — 默认通过 attachment 暴露 Agent listing，减少基础 prompt 常驻内容。
- `0cae893` — 压缩 deferred tool namespace 指引，保留按需发现契约。
- `e742b05` — 精简 Agent orchestration guidance，删除重复说明。
- `1941b48` — 记录 prompt context 精简结果与剩余风险。
- `3133565` — 保持 deferred app namespace 相互独立，避免同名工具集合覆盖。
- `c080f70` — 增加统一模型发现入口、共享 Model Picker 缓存及 OpenAI/Anthropic gateway 回归测试。

### 变更内容

#### SSH 交互与执行边界

- SSH 本地 TUI 只负责 transport、认证 proxy 和权限交互；tools、skills、plugins、Agent、hooks、MCP、文件索引和 transcript 保持由 managed remote child 执行，避免加载本机项目上下文。
- `--settings`、`--setting-sources`、provider/upstream、Auth helper、custom headers、client certificate/key 和网络代理配置留在本地；原始配置、路径与 secret 不进入远端 argv/environment，远端 settings 也不能覆盖 host-managed provider/Auth/session 标记。
- permission mode、永久 permission rules、interrupt/cancel acknowledgement 和 replayed response 通过 control protocol 同步；失败或乱序响应不会错误提交本地状态。
- remote-owned history 在接受新输入前完成 bootstrap，保留 UUID、hidden/meta 消息、compact boundary 和顺序并与 live echo 去重；退出提示使用远端 session identity、target 和 cwd 生成可安全复制的 SSH resume 命令，本地不再双写 transcript。
- SSH `!command` 在 managed remote cwd 执行，和模型 turn 串行互斥；输入、stdout 与 stderr 以转义后的 synthetic transcript 提供给后续模型 turn，并保留中断、部分输出与退出状态。
- PromptInput 查询远端目录和 fuzzy index，支持 cold-index refresh、目录连续补全，以及包含空格、引号、反斜杠、美元符号、反引号和 Unicode 的路径。
- managed SSH bootstrap 与 workspace directory validation 使用远端语义，并为慢速认证、请求取消与断线 cleanup 提供明确边界。
- 远端 Agent 的 assistant/tool-result progress、Bash 和未知 MCP tool card 可在本地 TUI 显示；display-only fallback 不进入本地 execution catalog，也不能在本机执行。

#### Prompt context 与 deferred tools

- 主会话操作安全、Bash Git/PR、Explore 和 Plan 的静态说明在保留授权、安全、只读与输出契约的前提下合计从 13,439 缩至 3,833 字符，四类提示合计估算约减少 2,402 tokens；普通主会话冷缓存请求约减少 1,715 tokens。
- Agent listing 默认移入增量 attachment，首轮仍包含完整可用类型与权限，后续只发送增删；Agent orchestration guidance 合并重复的 foreground/background、fresh-context、briefing 和 resume 说明。
- deferred tool namespace 对同一 MCP namespace 的大列表使用汇总索引并保留精确增量状态；26-tool 样本从 935 缩至 64 字符。不同 Codex App namespace 保持独立，避免同名集合覆盖或错误路由。
- 新增 prompt context 优化设计与结果文档，记录测量基线、cache 稳定性收益、节省来源和未覆盖风险。

#### 模型发现与缓存

- `CLAUDE_CODE_USE_OPENAI=1` 时自动发现模型：ChatGPT OAuth 查询 Codex models endpoint，API key billing 查询 `OPENAI_BASE_URL/v1/models`，未配置 base URL 时使用 OpenAI 默认 API。
- Anthropic API billing 在设置 `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` 和 `ANTHROPIC_BASE_URL` 时查询 gateway `/v1/models`；`ANTHROPIC_AUTH_TOKEN` 使用 Bearer 且优先于通过 `x-api-key` 发送的 `ANTHROPIC_API_KEY`，普通 `CLAUDE_CODE_OAUTH_TOKEN` 不作为 gateway 发现凭据。
- base URL 会规范化为唯一的 `/v1/models` 路径；OpenAI 默认 API 过滤到受支持的 GPT/o-series/Codex 系列，自定义 OpenAI-compatible endpoint 与 Anthropic gateway 保留响应中声明 API support 的其他模型，hidden 项在 Model Picker 标记为 `(Hidden)`。
- OpenAI、Anthropic gateway 与既有 bootstrap model options 统一使用 `additionalModelOptionsCache`；启动模式固定时不再维护 OpenAI 专用缓存。
- 发现被禁用、缺少 base URL/认证、网络失败、超时或响应 malformed 时保留已有共享缓存，并回退到缓存或内置模型；成功且格式有效的空模型列表是 authoritative result，会清除对应 identity 的旧发现缓存，而不是恢复旧项。
- OpenRouter 仅作为 OpenAI-compatible `/v1/models` 测试目标，未增加 provider、路由、环境变量或专用缓存。

### 测试覆盖

- SSH focused tests 覆盖 settings/auth boundary、history replay、permission control、远端目录验证、cold-index refresh、特殊字符路径与 managed lifecycle；prompt tests 覆盖 Agent attachment、deferred namespace 和精简后的工具指引。
- OpenAI model options、bootstrap、OpenAI compatibility 和 auth env focused tests 通过，覆盖 discovery disabled、缺少 base URL、无可用 gateway auth、网络失败及失败时保留共享缓存；使用 `~/.codex/auth.json`、mjclouds Anthropic/OpenAI-compatible profile 和 OpenRouter profile 完成真实发现请求，分别发现 9、13 和 421 个可用模型。
- 使用当前源码构建 binary，并逐个打开 5 个 `~/.claude/settings*.json` profile 的 `/model` picker，验证当前项定位、滚动、方向键移动和 Esc 不保存；`v2.1.213` 完整 release gate 由本条目对应的发布验收流程执行。

## 2026-08-19 - v2.1.212 - SSH 权限同步与远程执行边界

### 版本状态

- 准备发布版本：`v2.1.212`。
- 本次发布覆盖 `v2.1.211..v2.1.212` 至 2026-08-19 的 SSH 权限模式同步、远程 shell、既有 Direct Connect 控制协议加固和本地/远端执行边界修复。
- `package.json` 继续保持 `0.0.0-dev`；发布产物版本由构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.212`。

### 关联提交

- `b82848a` — 同步 SSH 本地 TUI 与 managed remote child 的 bypass 权限状态，并在远端确认成功后更新本地模式。
- `3fa3cb4` — 将 shell、工具和项目上下文执行收敛到 managed remote child，并隔离本地 SSH UI 的项目设施。
- `06a9203` — 加固 Direct Connect control schema、permission cancellation 和 late response cleanup。
- `8a9381d` — 完成 remote session release candidate 的边界检查、测试与发布元数据。

### 变更内容

#### SSH 权限模式与控制协议

- `/plan`、`/yolo` 和 Shift+Tab 通过 SSH control request 同步到 managed remote child；显式 CLI permission 参数在 remote child 启动命令中转发。本地 UI 只有在远端成功确认 live mode change 后才提交模式变化，失败或乱序响应会恢复已确认状态。
- root remote child 只有在 host-managed provider、SSH remote marker 和非空随机 capability token 同时成立时才能使用 bypass；settings env 无法伪造或覆盖这些会话能力标记。
- 永久 permission updates 在 SSH、Direct Connect 和 Remote Session permission response 中保持完整；SSH manager 额外处理 replayed permission response、interrupt acknowledgement、取消超时、断线和 pending request cleanup。
- 本次发布不新增 Direct Connect transport；它在 `v2.1.211` 中已经是 HTTP session + WebSocket remote transport。本次仅使用完整 control schema 拒绝 malformed frame，跟踪 pending permission request，并在 server cancellation 到达时移除对应权限提示，避免 stale prompt 和取消后的迟到响应。

#### 远程 shell 与 transcript

- SSH 会话中的 `!command` 直接在 managed remote child 的远端 cwd 执行，不再发送给模型或误在本地主机运行；shell 与模型 turn 串行互斥，并支持中断、部分输出和明确退出状态。
- 远程 shell 输入、stdout 和 stderr 经过 XML 转义后写入 synthetic transcript，并立即尝试持久化；持久化失败会记录 debug error，但不改变已经成功的 shell 结果。后续模型 turn 可以引用内存中的真实远端输出，同时避免 transcript markup 注入。
- direct-shell control request 要求匹配每次会话生成的 capability token；缺失、空值或不匹配时 fail closed。

#### 本地与远端执行边界

- 本地 SSH 进程仅保留 TUI、SSH transport、认证 proxy、账户 onboarding 和 permission UI；tools、skills、plugins、agents、hooks、MCP、LSP、scheduler、文件索引、附件、repository context 和 remote transcript 均由 managed remote child 负责。
- SSH local UI 使用固定安全 slash-command 列表，并跳过本机 `CLAUDE.md`/Memory、Git repository、installed plugins、startup hooks、Logo recent-session preload、background housekeeping 和 spinner plugin predicate 扫描，避免把本机项目上下文泄漏到远端会话。
- SSH root argv 解析统一处理 `--`、dash-prefixed required values、agent/model precedence、auto-mode aliases 和 attached short options；明确拒绝 remote 不支持的 worktree、tmux 与 SDK URL 组合，并将 remote-owned advisor 参数转发给 managed child。
- 所有 remote execution session（Remote Session、既有 Direct Connect 和 SSH）当前都禁用本机 IDE integration、local tools 和 local skill watcher，避免本机 IDE/workspace 与远端执行上下文混用。该保守边界是 SSH 隔离所必需的，也意味着即使 Direct Connect server 与本机共享 workspace，remote session 也不会暴露本机 IDE MCP tools。

### 测试覆盖

- 当前六文件 SSH focused suite 共 86 项测试通过，覆盖 permission mode、capability token、direct shell、transcript、argv parsing、部署与 managed control lifecycle；Direct Connect control protocol 的 malformed request、server cancellation、socket close cleanup 和 late response 有专用回归测试。
- TypeScript、ESLint、missing import/asset audit 和 `git diff --check` 通过；实现阶段使用 `pojun-master` root 与 `test` 用户验收远端 shell、模型读取 shell transcript、`/plan`、`/yolo`、Shift+Tab 和 CLI bypass，ControlMaster cleanup 成功。
- debug log 证明 remote child 从 `bypass=false` 启动，收到并确认 `bypassPermissions` control request；最新 boundary run 未再观察到本机 Memory、Git repository 或 installed plugins 的加载日志。

## 2026-08-17 - v2.1.211 - Remote SSH 部署与生命周期加固

### 版本状态

- 准备发布版本：`v2.1.211`。
- 本次发布覆盖 `v2.1.210` 之后至 2026-08-17 的 SSH 超时、Remote binary 部署与 ControlMaster 生命周期修复。
- `package.json` 继续保持 `0.0.0-dev`；发布产物版本由构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.211`。

### 关联提交

- `37c0ba0` — 延长 SSH command timeout，并允许较慢的远端认证和连接重试完成。
- `c8d1585` — 强化 Remote SSH 分块部署、生命周期日志、ControlMaster cleanup 与短 ControlPath。
- `b20724c` — 首次补充 Remote SSH 加固说明；本条目将误放在 `v2.1.210` 下的内容移至正确版本。
- 当前维护本条目的 release metadata commit 因提交时 hash 尚未生成，不在关联提交中自引用；完整范围以 `v2.1.210..HEAD` 为准。

### 变更内容

#### SSH 连接与生命周期

- SSH command timeout 延长至 2 分钟，并使用 30 秒连接超时与 3 次连接尝试，允许较慢的远端认证和连接重试完成。
- ControlMaster 使用系统原生临时目录中的 96-bit 短随机 socket path，避免 macOS OpenSSH 的 Unix socket 路径长度限制并保持 Windows 兼容。
- SSH Remote 为 probe、部署、proxy、remote child 和 ControlMaster lifecycle 增加 debug log，并在启动失败、断线或正常退出时幂等清理远端 socket、认证 proxy 与本地 ControlMaster。

#### Remote binary 部署

- Remote binary 改为按 2 MiB 分块上传，每块校验 SHA-256 并对瞬时传输失败重试；全部完成后再次校验完整文件，再通过临时文件和原子 `mv` 安装，避免 partial binary 被执行。

### 测试覆盖

- SSH focused tests 覆盖慢速认证参数、分块上传与 checksum、瞬时失败重试、短 ControlPath，以及启动失败、断线、正常退出和 cleanup 失败时的幂等资源清理。
- 发布门禁要求 SSH focused tests、`make release-check VERSION=2.1.211`、发布版本 binary 构建与版本输出验证通过；真实 `pojun-master` 验收确认已安装 `v2.1.210` 无法完成 remote binary 部署，而 `./built-claude` `v2.1.211` 命中已校验 remote cache、启动 remote child 并进入远端 TUI。

## 2026-08-16 - v2.1.210 - SSH Remote、安全认证隧道与任务详情增强

### 版本状态

- 准备发布版本：`v2.1.210`。
- 本次发布覆盖 `v2.1.209` 之后至 2026-08-16 的 SSH Remote、SetGoal 输出、Terminal task 参数展示与发布门禁修复。
- `package.json` 继续保持 `0.0.0-dev`；发布产物版本由构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.210`。

### 关联提交

- `c0d0f78` — 在 Terminal 后台任务详情中保留并显示原始参数数组。
- `90d5325` — 在 SetGoal tool output 中显示当前目标内容。
- `eb8dbc3` — 默认启用安全的 SSH Remote 会话、认证隧道和 Linux remote binary 部署。
- `d054818` — 将本地解析后的 model 显式传给 SSH remote child。
- `a036cbf` — 修复 `/terminal` command source 合并冲突，并补齐 SSH lifecycle、managed env、root argv 与 Terminal detail 发布门禁覆盖。
- `444a7d3` — 修正 deep-research binary gate 对合法 source shortfall 的误判，并严格验证缺失 rank 的零工具调用契约。
- `7b2e0d2` — 将本地解析后的 model 显式传给 `ssh --local` child。
- `a563c88` — 将 release code-review gate 限定到显式解析的 release commit range，避免自动扩大审查范围。
- `91fa57f` — 准备 `v2.1.210` 的版本号、README 与 CHANGELOG 发布元数据。
- `92728c5` — 补充 local SSH model forwarding 与 bounded code-review gate 的发布说明。
- 当前维护本条目的 release metadata commit 因提交时 hash 尚未生成，不在关联提交中自引用；完整范围以 `v2.1.209..v2.1.210` 为准。

### 变更内容

#### SSH Remote 与认证边界

- 默认构建启用 `SSH_REMOTE`，新增 `claude ssh <host-or-config> [dir]`：本地 TUI 通过 stream-json 驱动远端 Linux child，支持 SDK 消息、tool permission allow/deny/cancel、interrupt 与断线清理。
- SSH host 可以直接使用 `user@host`、`~/.ssh/config` alias，或 settings 中的 `sshConfigs` ID；managed config 可声明 port、identity file 和默认远端目录，命令行 `[dir]` 可覆盖该目录。
- API/OAuth 凭据仅由本地 provider-aware Unix socket proxy 注入；远端 child 只收到 placeholder 与 reverse-forwarded socket path，不继承本机 OpenAI/Anthropic credential、base URL 或 auth token。
- 本地 proxy 分别限制 OpenAI `POST /responses` 与 Anthropic `POST /v1/messages`、`POST /v1/messages/count_tokens`，过滤请求和响应中的 credential/cookie headers，限制 request body，并拒绝非 loopback 明文 HTTP upstream。
- SSH Remote 将本地已解析 model 作为 `--model` 转发给 remote child；`ssh --local` 同样显式传递该 model，使自定义 gateway/model settings 在两种 child 启动路径中保持一致。

#### Remote binary 构建与部署

- SSH Remote 探测远端 Linux architecture，x64 主机使用 `linux-x64-baseline`，ARM64 使用 `linux-arm64`；远端 binary 按版本和 target 缓存在 `~/.cache/claude-ssh/` 并在部署前验证可执行版本。
- 发布 workflow 新增 `linux-x64-baseline` asset，并在生成 `SHA256SUMS.txt` 前校验完整平台 artifact 集；下载路径先核对 release checksum，再原子写入本地 cache 和远端目标。
- 开发态仅直接使用当前可执行文件相邻的 `dist/release` artifact，不从工作目录加载同名 binary；只有从 GitHub Release 下载的 asset 才要求 `SHA256SUMS.txt`，checksum 缺失或不匹配时 fail closed。

#### Goal 与 Terminal task 展示

- `SetGoal` tool output 显示当前目标内容，普通模式按显示宽度截断，verbose 模式保留完整多行目标。
- Terminal 后台任务保存原始 `args` 数组，并在任务详情中以 JSON 形式展示 command、args 与 cwd，避免只看到 executable 而无法还原启动参数。
- 用户输入 `/terminal` 时保留 `getCommands()` 中同名的内置 slash command 与 bundled Terminal skill；plugin/MCP command source 合并不再误删用户命令，用户侧优先打开 Terminal task 详情，模型侧 Skill lookup 仍保留原有 skill。

### 测试覆盖

- SSH focused tests 覆盖连接配置与输入校验、shell quoting、stream-json init/readiness、消息与 permission control、interrupt、早退/断线、OpenAI/Anthropic auth tunnel、settings env 隔离、header/route/body 安全边界、local/remote model forwarding、baseline target、checksum 与 cache 约束。
- build/release tests 覆盖默认 `SSH_REMOTE` feature、Linux x64 baseline target、release artifact 清单、checksum 生成顺序与 npm platform package 排除规则。
- SetGoal output、Terminal task details 和 `/terminal` command/skill name collision tests 覆盖短/多行/宽字符目标、后台参数持久化、UI 展示、真实 command source merge 与 user/model invocation 分流；deep-research driver regression 额外覆盖少于 15 个 unique URL 时实际来源 exact-once WebFetch、缺失 rank 的 `url: null`/`missingReason`/zero-tool 契约及非法 shortfall；code-review driver regression 验证使用解析后的 `<release-base>..HEAD` 且禁止扩大 diff range；发布门禁继续要求 focused tests、`make release-check`、当前 `built-claude` scripted tmux 交互和 release/docs audit 同轮通过。

## 2026-08-10 - v2.1.209 - Workflow 终态、失败诊断与会话一致性修复

### 版本状态

- 准备发布版本：`v2.1.209`。
- 本次发布覆盖 `v2.1.208` 之后至 2026-08-10 的 effort、自动压缩、主线程目标与 Workflow runtime 修复。
- `package.json` 继续保持 `0.0.0-dev`；发布产物版本由构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.209`。

### 关联提交

- `5c31e45` — 保持用户显式配置的 effort，不再根据模型 capability 静默降级。
- `66f9543` — 保留自动压缩与 Workflow failure 的原始错误、usage 和 retry 详情。
- `92220db` — 串行化同一 Workflow run 的进程内及跨进程 session mutation。
- `50684e4` — 允许主线程通过 `SetGoal` 设置自主完成目标，并隔离 Agent context。
- `b027a8b` — 收敛未等待的 runtime call，保护 Workflow task、run 与 terminal 状态一致性。
- `af64f72` — 移除 declarative Workflow 的默认 stall timeout，仅在显式配置正数阈值时启用 stalled 中止与重试。
- `fb84d33` — 补充本版本 Workflow stall 修复的发布说明；该提交仅维护 release metadata。

### 变更内容

#### Effort 与自动压缩错误保真

- 用户显式配置的 `xhigh`、`max`、`ultra` 和 `ultracode` 按 provider 映射后传入 API，模型 capability 仅限制可选档位，不再静默覆盖已有配置。
- 自动压缩遇到 `429`、rate limit 或 usage limit 时保留原始错误文本并恢复为 rate-limit/429 分类，不再统一伪装成 prompt-too-long；其他 blocking-limit 场景继续返回明确的上下文过长错误。

#### 主线程目标与 Workflow 诊断

- 主线程新增 `SetGoal` 工具并复用 `/goal` Stop hook，在目标尚未完成时阻止会话提前结束；Agent context 的工具过滤和运行时校验继续拒绝修改主会话目标。
- Workflow retry 与失败路径保留 logical worker、attempt、error kind、token、tool use、duration 和原始错误详情；跳过、暂停与终止路径固化相应 task/attempt 状态及当前 usage。
- 同一 Workflow run 的 session 更新通过进程内 mutation queue 与 canonical path 上的跨进程文件锁串行提交，并保留第一个 terminal 结果。

#### Runtime 终态完整性

- Workflow script 返回后等待已启动的 `agent()` 与 child `workflow()` runtime call 收敛，未等待或传递性启动的失败不会被误报为 completed。
- 重复 Workflow run ID 不再注册第二个 task；task 注册失败会留下可诊断的 failed session，terminal 后的迟到进度不能覆盖 task/run 终态。
- official-style script runtime 与 declarative Workflow Agent 未显式配置 `stallMs` 时均不附加隐式 stall timeout，可保持 running 直到真实终态；只有调用方显式配置正数 `stallMs` 时才启用 stalled 中止与重试。

### 测试覆盖

- effort、blocking-limit/compact error、SetGoal 隔离、Workflow usage/retry/session concurrency/runtime terminal integrity 均有对应 focused regression tests。
- 发布门禁要求完整执行 changelog 校验、TypeScript、ESLint、missing asset audit、`git diff --check`、ripgrep packaging tests 与当前源码 binary build/smoke；Python 验证脚本生成的 bytecode/cache 不进入 release payload。
- binary-side 验收使用 scripted tmux 覆盖直接/嵌套 Agent、Workflow、受控 retry/failure、`/deep-research` 和 `/code-review`；任一缺少稳定 ID、terminal marker、debug evidence 或副作用检查的目标均不得判为通过。

## 2026-08-04 - v2.1.208 - Agent、Workflow 生命周期验证与重试可靠性修复

### 版本状态

- 准备发布版本：`v2.1.208`。
- 本次发布覆盖 `v2.1.207` 之后的 Agent、Workflow、coordinator 和 release validation 生命周期修复。
- `package.json` 继续保持 `0.0.0-dev`；发布产物版本由构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.208`。

### 关联提交

- `c70318b` — 修复并发 teammate 注册时的 Team 配置覆盖与同名冲突。
- `564d0e3` — 修复 transient Workflow worker 重试，并保留 logical worker 与 attempt 诊断。
- `604e54f` — 支持发现并合并 persisted Workflow runs。
- `3c420ae` — 使用稳定 target identity 修复 coordinator Agent 视图导航。
- `a4bab5c` — 增加 Workflow runtime release gate 覆盖。
- `9db95a5` — 强制 Agent 与 Workflow 生命周期完成证明。
- `95f3743` — `docs: record unreleased workflow validation changes`，记录本次 Agent、Workflow 生命周期验证与重试可靠性修复。

### 变更内容

#### Team 与 Workflow 可靠性

- 并发 teammate 注册、删除和模式更新在最新 Team 配置上串行提交，避免 stale snapshot 覆盖成员状态，并为同名 teammate 分配稳定名称。
- transient Workflow worker 只重试失败的 logical worker，成功 worker 不重复执行；deterministic、schema 和 permission failure 不自动重试。
- Workflow 记录 task、run、phase、logical worker、attempt、error kind 和 terminal 状态，详情保留失败根因与重试链路。
- 进程重启后可以发现 persisted Workflow runs，并以 live run 优先、按 `workflowRunId` 去重提供只读 fallback。

#### Coordinator 与 Agent transcript

- coordinator 使用稳定 target identity 管理 main、background、Agent 和 Workflow 导航，目标消失时确定性回退到可见祖先或主线程。
- `local_agent` 与 `in_process_teammate` 统一 viewed-Agent 选择语义；正在查看的 terminal teammate transcript 在退出视图前保持完整。

#### Release validation 生命周期门禁

- binary gate 必须观察真实 Agent terminal marker、assistant transcript、Workflow worker/phase terminal、task notification 和主 prompt 恢复后才允许 cleanup 或判定通过。
- release driver 对缺少 terminal evidence、notification 或稳定 Task/Run/Agent ID 的场景 fail closed，避免仅凭 pane 文本或状态文件产生假阳性。

### 测试覆盖

- Team、Workflow retry/diagnostics、persisted Workflow、coordinator selector、viewed Agent transcript 和显式 permission mode focused tests 通过。
- `test-release-driver.py`、`bunx tsc --noEmit --pretty false`、`bun run lint`、`make release-check` 和 `make build` 通过。
- built binary 生命周期验收通过 Agent 前后台、nested Agent、inline Workflow、`/deep-research`、`/code-review`、deterministic failure detail 和 partial transient retry targets。

## 2026-08-02 - v2.1.207 - MCP Skill 生命周期与 Agent transcript 上下文修复

### 版本状态

- 准备发布版本：`v2.1.207`。
- 本次发布覆盖 `v2.1.206` 之后至 2026-08-02 的 Agent transcript 上下文修复与 MCP Skill over MCP 生命周期实现。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.207`。

### 关联提交

- `5ac290f` — 2026-08-01 — `fix: preserve agent transcript context`
- `1ade751` — 2026-08-02 — `feat: implement MCP skill extension lifecycle`

### 变更内容

#### Agent transcript 上下文与会话切换

- 选中 local Agent 或 in-process teammate 时，REPL transcript 使用该任务自己的 messages、运行状态和 in-progress tool use，不再错误回退或混入 leader 会话内容。
- 进入 transcript 模式时同时冻结当前 task identity、message length 和 streaming tool-use length；即使随后任务状态变化，当前 transcript 仍绑定进入时选中的 Agent，上下文不会在会话之间漂移。
- 统一 viewed Agent selector，使 local Agent 与 in-process teammate 共享明确的选择语义；无选择、无效 task ID 或非 Agent task 均不静默回退到其他任务。

#### Skill discovery、identity 与完整性

- 普通 MCP server 支持 `io.modelcontextprotocol/skills` 扩展的 `skills/list`、`skills/get`、empty/partial listing 和 direct/unlisted URI activation；Skill identity 绑定 host-assigned server 与完整 URI，不再依赖名称或 `skill:` scheme，并为同名不同路径 Skill 生成可区分的调用名称。
- `resources[]` 作为完整 manifest 绑定 `SKILL.md` 与 supporting resources，逐文件验证 canonical `sha256:` digest，并要求 listing frontmatter 与实际 `SKILL.md` frontmatter 逐字段一致；content-addressed cache 同时绑定 server identity、URI 和完整 manifest snapshot。
- 保留无 `resources[]` dynamic Skill 和 legacy single-file Skill 的加载路径，但不为 dynamic content 建立持久 cache，且 supporting-resource 访问默认 fail closed。

#### Resource scope 与目录读取

- `ReadMcpResourceTool` 将 supporting-resource 访问绑定 active Skill 的 originating server、Skill URI 和 manifest grant，在模型看到内容前验证 text/blob 原始内容 digest，并拒绝未列出、跨 server、响应缺项、额外资源和 malformed base64。
- 新增 `ReadMcpResourceDirTool` 和 `resources/directory/read` pagination；目录访问限制在显式 Skill root 内，结果由 manifest 推导 direct children 和 metadata，拒绝 ancestor traversal、跨 origin、unlisted child 与 incomplete listing。
- 普通 MCP Skill 顺序激活时替换上一 Skill 的远程资源 scope，避免权限累积；可信 Agent definition 显式 preload 的多 Skill union 保持原有设计。

#### Codex Apps 隔离

- Codex Apps 继续使用独立的 `resources/list + mimeType: "mcp/skill"` lazy materialization，不受普通 MCP Skill extension discovery、resource grants、cache 和 attachment guard 影响。
- 声明 Skill extension 的普通 MCP server 不能通过 generic attachment preload 绕过 `skills/get`、digest、frontmatter identity 或 SkillTool permission gate；普通 generic MCP resources 与 host-owned Codex Apps 保持原行为。

### 测试覆盖

- `src/state/selectors.test.ts` 覆盖 leader 无选择、无效 task ID、local Agent、in-process teammate 和 teammate-only selector 边界。
- MCP focused suite 共 `82 pass`、`0 fail`，覆盖 canonical manifest、`skills/get`、direct URI、domain-native URI、same-name disambiguation、frontmatter identity、per-resource digest、directory pagination、cache identity、dynamic fail-closed、root containment 和 sequential scope replacement。
- `bunx tsc --noEmit --pretty false`、`bun run lint`、`git diff --check`、`git diff --cached --check` 和 `make build` 均通过；发布前重新构建并校验 `2.1.207 (Claude Code)` 产物。
- scripted tmux runtime validation 通过 canonical list/load/invoke、direct URI、same-name activation、supporting-resource allowlist、directory pagination、same-identity cold/warm cache、dynamic no-manifest denial、ancestor directory denial，以及 OAI/non-OAI settings 下 ordinary MCP 与 Codex Apps materialization 隔离。
- non-OAI ordinary MCP invocation 已 qualified passed；真实 settings proxy 下的 authenticated OAI ordinary invocation和实际 authorized Codex Apps 调用仍为 `not covered`，未将临时 MITM harness 的失败归因于产品路径。

## 2026-08-01 - v2.1.206 - Coordinator、MCP Skill 与 Agent 生命周期增强

### 版本状态

- 准备发布版本：`v2.1.206`。
- 本次发布覆盖 `v2.1.205` tag 之后至 2026-08-01 的全部提交。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.206`。

### 关联提交

- `9a9d4b5` — 2026-07-31 — `fix: collapse nested agents in coordinator status`
- `710d4f2` — 2026-07-31 — `fix: align recursive coordinator navigation and rows`
- `26f95b3` — 2026-08-01 — `feat: expose MCP skill provenance`
- `7da0067` — 2026-08-01 — `feat: route nested agents through coordinator worker`
- `51721b7` — 2026-08-01 — `docs: document coordinator worker changes`

### 变更内容

#### Coordinator 与 Agent 生命周期

- Coordinator 主视图聚合递归子 Agent，支持 root、child、grandchild transcript 导航，并隔离 Workflow Agent 子树；Agent 行显示真实类型、description、焦点状态和运行中后代数量。
- Coordinator 模式（受 `COORDINATOR_MODE` 构建特性控制，不在默认构建中）恢复内置 `worker` Agent，提供自主执行任务所需的工具、权限和运行轮次，并约束 Worker 的任务范围、子 Agent 派生、错误处理和结果汇报。
- nested Agent 在父 Agent 仍运行时将终态 notification 路由到父 Agent；父 Agent 已结束、不存在或不可消费时回退主线程，避免结果在 Coordinator 上下文中重复展示。
- Agent 结束时检查未匹配的 `tool_use`；工具调用尚未完成时进入 failed 状态，不再使用旧文本结果错误生成 completed 状态。

#### MCP Skill 与 Codex Apps 来源

- 非 Codex MCP server 支持通过 `io.modelcontextprotocol/skills` 扩展和 `skills/list` 发现社区 Skill over MCP，并通过 `resources/read` 延迟加载 `skill://<name>/SKILL.md` 内容。
- Skill 来源拆分为 `MCP skills` 与 `Codex skills`，slash autocomplete 增加 Codex 来源标记；远端 Skill 内容不会获得工具、hook、model、agent 或 shell 执行权限。

### 测试覆盖

- Coordinator 行模型、Worker 定义、nested notification 路由、通知去重、未完成 tool use 失败、前后台续接、MCP Skill discovery 和来源展示均有 focused test 覆盖。
- `make release-check` 通过：CHANGELOG、TypeScript、ESLint、缺失导入审计和 `git diff --check` 全部通过；本轮 `built-claude` scripted tmux 验证通过 direct Agent 前后台生命周期、nested Agent、Workflow/WorkflowTool、task/notification、`/deep-research` 和 `/code-review`。
- `/deep-research` 验证 5 次 WebSearch 与 15 次 WebFetch exact-once；`AgentTool.nesting.test.ts` 的额外 worktree 断言受当前 Agent Teams 计划门控影响，未将未覆盖部分伪造为通过。

## 2026-07-27 - v2.1.205 - Agent 权限继承、Workflow 稳定性、release notes 校验与用量成本修复

### 版本状态

- 准备发布版本：`v2.1.205`。
- 本次发布覆盖 `v2.1.204` tag 之后至 2026-07-27 的提交。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.205`。

### 关联提交

- `2f0331a` — 2026-07-25 — `update: expose ChatGPT usage and reset controls`
- `ccbbd3e` — 2026-07-26 — `update: bundle and validate release notes`
- `b89577c` — 2026-07-26 — `fix: inherit agent permissions across launches`
- `cca50c2` — 2026-07-27 — `fix: harden agent and workflow launches`
- `7164ec2` — 2026-07-27 — `fix: undefined of usage.input_token bug`

### 变更内容

#### Agent 与 Workflow 权限继承

- Agent tool 的 `mode` 改为可选；未显式指定时继承调用方权限。父会话为 `bypassPermissions` 时，模型直接派发的 direct、resume、named、process/pane 和 in-process Agent，以及省略 `permissionMode` 的 Workflow Agent 均保持 bypass。
- 普通 Agent mode 按官方权限等级限制提权，同时保留可信 Agent definition 的 `permissionMode` 提权能力；父会话为 bypass 时忽略模型自动生成的较低 mode，避免被意外降为 `default` 或 `acceptEdits`。Workflow 配置中显式声明的 `permissionMode` 仍作为可信 launch context 生效；plan approval 后同步 task 与 team member mode。
- Agent definition 的 `tools`、`disallowedTools` 及 `Read(example.txt)`、`Bash(npm test)` 等参数化 permission rules 传播到 schema、session allow rules 和子进程 CLI flags。

#### Workflow runtime 与发布门禁

- bundled deep-research 新增单一 passive `select-sources` phase：统一按 Search worker/result 顺序去重并选择 15 个 URL，15 个 Fetch worker只消费各自的 `oneBasedRank`；缺少 rank 时不编造或替换来源，binary gate 校验 Search/WebFetch exact-once、共享 rank 一致性、retry 与意外工具调用。
- Script Workflow 的 Agent stall 现在同时中止子 controller 并终止 runtime await；即使底层 Agent call 忽略 abort，parallel workflow 仍会将该 Agent 记为 failed 并进入 task/run/notification 终态，不再永久停在 running。
- built-claude 验证 launcher 在 `env -i` 隔离下仅透传大小写 proxy 变量，不传播 auth 或无关宿主变量；binary driver 等待持久化 task notification，并将 Workflow 未完成时未执行的 UI 检查明确标记为 skipped。

#### ChatGPT usage 与 release notes

- `/usage` 和 Settings Usage 支持 ChatGPT 用量窗口及 rate-limit reset credits，reset 操作经过确认并在成功后刷新显示。
- release notes 改为从内置 `CHANGELOG.md` 读取并按当前 binary version 截断；新增 changelog 格式、版本和发布脚本校验。

#### 用量成本计算修复

- 非流式 fallback 路径在 API 响应缺失 `usage` 时不再崩溃：调用侧改用归一化后的 `usage`，`calculateUSDCost` 增加缺失 `usage` 的边界守卫并按零成本处理，修复 `undefined is not an object (evaluating '$.input_tokens')`。

### 测试覆盖

- Agent permission、resume、foreground/background continuation、teammate propagation、Workflow stall terminalization、bundled deep-research source-selection 和 release driver focused tests 均通过；TypeScript、ESLint、missing imports/assets audit 与 `git diff --check` 通过。
- `src/utils/modelCost.test.ts` 覆盖 `calculateUSDCost` 在缺失 `usage` 时返回 0 且不抛异常、正常 `usage` 仍计算正成本。
- 同一 Round 9 fresh `2.1.204` binary（SHA-256 `7b61f508bebf4c2d71e6d00fa07494194a9723bd0fbd79ebd66afc4714875951`）完成 readiness、direct foreground→background、nested Agent、inline Workflow UI/task/notification、deep-research 和 code-review 交互矩阵；5 个 Search 与 15 个 Fetch worker 均 exact-once，15 个 Fetch URL 全部匹配共享 source rank，且未留下本轮 task/process/tmux 或 Git 副作用。

## 2026-07-24 - v2.1.204 - Workflow/Agent 失败记账、重试恢复与 OpenAI Web Search

### 版本状态

- 准备发布版本：`v2.1.204`。
- 本次发布覆盖 `v2.1.203` tag 之后至 2026-07-24 的提交。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.204`。

### 关联提交

- `f9f637a` — 2026-07-21 — `update: README`
- `a9af0b1` — 2026-07-21 — `remove: name incorrect`
- `cc70099` — 2026-07-22 — `test: cover workflow agent failure validation`
- `e4e8130` — 2026-07-22 — `fix workflow agent failure accounting`
- `500103b` — 2026-07-22 — `fix workflow retry identity edge cases`
- `fc1f1cc` — 2026-07-22 — `fix workflow retry and resume consistency`
- `aac126c` — 2026-07-23 — `require runtime interaction in validation skills`
- `44dceca` — 2026-07-23 — `fix workflow agent scheduling consistency`
- `efa2fff` — 2026-07-23 — `update: Chaneglogs`
- `ea2b350` — 2026-07-23 — `update: validate release check example scripts`
- `31a07f1` — 2026-07-24 — `enable OpenAI web search workflows`

### 变更内容

#### Workflow Agent 失败、重试与终态记账

- Agent terminal/API/structured-output 失败不再被当作成功；Local Workflow task 分离 logical Agent 与 physical attempt，并记录连续 retry lineage。
- automatic/manual retry 共用连续 attempt identity；旧 attempt 的迟到结果不能覆盖当前 active attempt。
- Workflow 状态页、详情页和 Coordinator 行按 terminal outcome 计算 completed、failed、skipped 与进度。

#### Resume、identity 与权限边界

- Workflow journal 和 declarative resume 仅复用 `completed` result；非完成 entry 不会污染或遮蔽后续完成 entry。
- resume identity 使用实际生效的 permission mode；Agent label 在整个 Workflow run 内唯一，重复 suffix 分配保持线性。
- Agent 显式 `mode` 进入 worker permission context；子 Agent 只能保持或收紧父会话权限。父会话为 `bypassPermissions` 且子 Agent未显式收紧时默认继承 bypass。
- foreground → background continuation 继续消费原 Agent stream，不重复启动 Agent。

#### Script Workflow 与 deep-research

- 删除 script Workflow 固定的 run-level Agent lifetime hard cap；声明式 spec 的 `defaults.maxAgents` 规划校验保留。`parallel()`/`pipeline()` 继续以最多 16 个活跃槽位执行大规模 fan-out。
- OpenAI/ChatGPT provider 启用 server-side `WebSearch`，将 Anthropic web-search schema、forced `tool_choice`、OpenAI Responses `web_search_call`、URL citations 和 usage 转换为现有 Anthropic-compatible stream 事件。
- bundled deep-research 为 5 个 Search worker 和 15 个 Fetch worker分配确定的一对一职责，避免每个 worker重复整个 phase fan-out；3 个 Verify worker各自产生一票，Verify/Synthesize 仅消费上游证据，不再自行调用本地工具或二次委派。

#### 发布门禁

- release validation 使用 repo 外动态 baseline 绑定当前 HEAD、Git 状态和本轮 `built-claude` metadata，不硬编码旧 commit/hash。
- binary gate 使用隔离副作用目录和正常现有账户认证，清除会覆盖私有 gate auth fixture 的 inherited API/OAuth 环境变量；credential 值不进入 evidence。
- readiness、Search/Fetch transcript tool-use/result 关联、process cleanup 和 forced-termination 判定均 fail-closed；历史 false-pass fixture 必须被拒绝。

### 测试覆盖

- Round 7 Feature tests 通过：AgentTool、WorkflowTool、LocalWorkflowTask、OpenAI compatibility、bundled workflow 和 release driver 相关测试均成功，TypeScript 通过；1001-Agent probe 完成 1001 个 logical/physical executions，最大 physical concurrency 为 8（`<=16`）。
- v2.1.204 发布准备时重跑 `make release-check` 通过：version guard、TypeScript、ESLint、missing imports/assets audit 和 `git diff --check` 均成功。
- 发布准备时 `make build` 生成 `2.1.204` binary（SHA-256 `0ec7399407c672eb315130110d4d792955739fef2ee8dfeaddfa075beceeeacf`），`./built-claude --version` 输出 `2.1.204 (Claude Code)`；本次相对上一轮仅为 `Makefile` 版本号变更，无运行时逻辑改动。
- 下列 binary-side 交互证据来自同一份源码在上一轮 `2.1.203` 构建下的验收（`31a07f1` 当时为待提交改动，现已提交，源码内容一致）：persisted binary driver 的 readiness、direct/nested Agent、foreground/background continuation、Workflow 内 Agent、`/workflows`、`/deep-research` 和 `/code-review high` 全部通过。
- `/deep-research` 实际完成固定 25 workers：WebSearch `5/5`、WebFetch `15/15`（11 成功、4 个符合契约的外部来源失败）、Verify `3/3`、Synthesize `1/1`；无 retry、替代工具、重复通知或遗留 tmux session。
- Release/docs audit 确认版本、README、CHANGELOG 范围和实现一致，diff/file-list 扫描未发现高置信度敏感信息；其唯一 placeholder finding 已由最终报告刷新关闭。
- 完整结论见 `docs/gate-check/2026-07-23-workflow-agent-release-gate.md`；原始 pane、debug log、Task/Run/Agent ID 和 cleanup evidence 保存在 `/tmp/cc-release-final-20260723/final-round-7/`。

## 2026-07-21 - v2.1.203 - Explore/Plan Agent、Codex Apps 与 Terminal 生命周期修复

### 版本状态

- 准备发布版本：`v2.1.203`。
- 本次发布覆盖 `v2.1.202` tag 之后至 2026-07-21 的提交。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。
- `Makefile` 默认构建版本为 `2.1.203`。

### 关联提交

- `eef7e23` — 2026-07-19 — `feat: add hosted Codex Apps MCP skills`
- `c2f2ed1` — 2026-07-19 — `fix: expose supported hidden OpenAI models`
- `8246689` — 2026-07-20 — `fix: harden Codex app and terminal lifecycles`
- `3143e6f` — 2026-07-20 — `fix: deliver terminal completion notifications`
- `0ce3afc` — 2026-07-20 — `release: prepare v2.1.203`
- `49cfc32` — 2026-07-20 — `remove: handoff`（仅删除临时交接文档，无运行时变更）
- `231eead` — 2026-07-20 — `fix: gate ChatGPT status by provider`
- `50988a1` — 2026-07-21 — `docs: complete v2.1.203 commit inventory`
- `2341b70` — 2026-07-21 — `test: isolate OpenAI bootstrap cache`
- `5aaa0e3` — 2026-07-21 — `fix: harden terminal and hosted app lifecycles`
- `cad9f94` — 2026-07-21 — `docs: plan instruction footprint reduction`（仅新增执行计划，无运行时变更）
- `199f088` — 2026-07-21 — `fix: embed platform ripgrep in packaged binaries`
- `e3b64c5` — 2026-07-21 — `merge: integrate origin/master`
- `ce05dff` — 2026-07-21 — `fix: simplify embedded ripgrep validation`
- `b79b677` — 2026-07-21 — `refactor: reduce model instruction overhead`
- `0fa556f` — 2026-07-21 — `update: add feature Explore Agent`
- `3da5846` — 2026-07-21 — `docs: consolidate v2.1.203 changelog`

发布证据整理和本条目维护提交（包括 `5e475c6`、`94d8d58` 及后续同类提交）不改变发布功能范围，因此不重复列入关联提交清单。

### 变更内容

#### Explore 与 Plan 内置 Agent

- 对齐 Claude Code `2.1.201` 的内置 Agent 注册逻辑，默认启用只读代码搜索 `Explore` Agent 和只读方案设计 `Plan` Agent。
- 移除恢复构建专用的 `BUILTIN_EXPLORE_PLAN_AGENTS` 编译期 gate，改用 `tengu_slate_ibis` GrowthBook gate；未取得远端配置时默认启用。
- 支持通过 `CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS=1` 显式关闭 `Explore` 和 `Plan`。
- 新增内置 Agent 注册回归测试，覆盖默认启用和环境变量关闭路径。

#### Codex Apps hosted MCP skills

- 新增 host-owned `codex_apps_plugins` MCP runtime，通过 `mcp/skill` resources 发现并按需读取 hosted skills，同时保持 Apps tools 与 skills 投影相互独立，避免重复暴露工具。
- 对 hosted skill 的来源、名称、URI、分页、内容大小和缓存进行限制；仅允许可信的 `codex_apps` 与 `codex_apps_plugins` server 进入该加载路径。
- Codex Apps transport 仅向固定 ChatGPT Apps MCP endpoint 注入 OAuth 与 account 信息，并在 `401` 后强制刷新 token 重试一次。
- Host-owned plugin resources 仅用于 hosted skill 发现，不再作为 generic MCP resources 暴露；缓存绑定 client identity 并增加 TTL。
- 修复同名 connector 的 mention 冲突，并改善包含空格或特殊形式的 Codex Apps mention 补全。

#### OpenAI 模型与 ChatGPT 状态

- OpenAI 与 ChatGPT Codex 模型列表不再无条件过滤 `visibility: "hide"` 的模型；名称符合支持范围且 `supported_in_api !== false` 时，可在 Model Picker 中以 `(Hidden)` 标识显示。
- CLI 启动前等待 ChatGPT utilization 预取完成，避免初始 plan/usage 状态竞态；API key 和非 OpenAI provider 不会请求 ChatGPT subscription usage。
- 隔离 OpenAI bootstrap 测试使用的 model options cache，避免组合测试结果依赖执行顺序。

#### Terminal 终态与 PTY 生命周期

- Terminal task 由统一后台 poller 同步状态和 preview；进程自然退出后自动停止轮询、清理 runtime registry、持久化最终输出，并仅发送一次完成通知。
- 根据真实 PTY 状态区分 `completed`、`failed` 与 `killed`，保留 `exitCode`、`signal`、termination reason 和 driver error。
- signal、close 和状态刷新在进程结束后继续 drain 尾部输出；Bun PTY driver 等待真实进程退出后再确认 signal。
- exited、closed 和 failed session 在 TTL 到期后主动 dispose；Background Tasks detail dialog 不再维护重复 polling。

#### 打包与模型指令

- 打包时校验并嵌入当前平台的 ripgrep，运行时提取到本地缓存，避免依赖系统安装。
- 精简模型指令中的重复内容，降低提示开销，同时保持 Agent、工具和交互约束不变。

### 测试覆盖

- Codex Apps、OpenAI model options、provider-gated ChatGPT plan/usage、Terminal lifecycle 与 AgentTool focused tests 通过。
- `make build` 通过；最新 `built-claude` scripted tmux 验收已确认 `v2.1.203` 启动及 Terminal PTY 生命周期。
- 本地 `built-claude` 真实交互成功调用 `subagent_type: "Explore"`；debug log 确认请求精确解析为 `Explore` 并完成前台 Agent 生命周期。
- 使用 dummy OpenAI credential 与受控 Responses SSE 完成相关发布验收，未使用真实 OpenAI/ChatGPT 凭据或外部 endpoint。

## 2026-07-19 - v2.1.202 - Terminal Tool、功能验收 Skill 与 Codex Apps 集成

### 版本状态

- 准备发布版本：`v2.1.202`。
- 本次发布的功能与修复范围从 `master`（`3df519a`）之后开始；下方列出影响运行时、测试、构建与发布工具的关联提交，纯 CHANGELOG 维护提交不重复自引用。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.202`。

### 关联提交

- `375159f` — 2026-07-19 — `feat: add Claude Code feature validation skill`
- `c6e07d4` — 2026-07-19 — `refactor: rename interactive terminal to Terminal`
- `4bb7a73` — 2026-07-19 — `feat: integrate Codex Apps with ChatGPT subscriptions`
- `5f91915` — 2026-07-19 — `release: prepare v1.2.202`（后续修正为 `v2.1.202`）
- `e93a6cd` — 2026-07-19 — `fix: restore OpenAI credential precedence`
- `10fe3f9` — 2026-07-19 — `fix: fix up bug of openai apikey order and usage data`
- `92fdb6c` — 2026-07-19 — `update: bundle test`
- `19f6ae0` — 2026-07-19 — `docs: clarify OpenAI usage authentication states`
- `03af8cc` — 2026-07-19 — `update: release validation tools`
- `16b341b` — 2026-07-19 — `fix: align Codex Apps with active credentials`

### 变更内容

#### InteractiveTerminal 重命名为 Terminal Tool

- 将 `InteractiveTerminal` 工具、task、command、bundled skill 和 UI preview 统一重命名为 `Terminal`，同步更新工具 schema、模型提示、结果格式和后台任务展示。
- 保留并强化持久 PTY session 的 `open`、`write`、`read`、`resize`、`signal`、`status`、`list` 和 `close` 生命周期；补充 shell 解析和 Bun PTY driver 行为。
- 扩展 Terminal Tool、task state、dialog preview、PTY session manager、shell resolution 和 binary integration 测试，移除旧 `InteractiveTerminalTool` 实现与测试路径。

#### Claude Code 功能验收 Skill

- 新增 `claude-code-feature-validation` skill，根据功能类型路由 source tests、构建检查、tmux TUI 验收、official parity 和外部状态验证。
- 补充 validation routing 参考文档与 eval cases，明确何时需要真实 binary、tmux、官方 CLI 对照及证据留存。

#### Codex Apps mention 与补全

- 新增 `@codex-app:{app-name}` mention 语法，仅从当前已发现且已过滤的 `codex_apps` 工具池解析对应 App，不恢复禁用 connector、不授予未发现能力，也不绕过工具权限。
- 将已选择 App 的名称、connector ID 和工具名称作为不可信 metadata 注入模型上下文，并引导 deferred tool 通过 `ToolSearch` 按需加载。
- PromptInput 在裸 `@` 和 `@codex-app:` 前缀下展示真实 Codex Apps 补全；补全项沿用统一 suggestion UI，并与文件、MCP resource 和 agent mention 区分。
- 防止 Codex App mention 被文件或 MCP resource mention 解析器重复处理，并避免 slash command / skill 展开内容误触发。

#### ChatGPT subscription 检测与 Usage UI

- 对齐 Codex 的 OpenAI plan 解析规则，从 ID token 的 `chatgpt_plan_type` claim 识别并规范化 `Plus`、`Pro`、`Team`、`Business`、`Enterprise` 等订阅名称。
- 保持 `OPENAI_AUTH_TOKEN`、`OPENAI_API_KEY`、auth file API key、ChatGPT OAuth 的原始模型 API 凭据优先级，并以当前实际选中的模型凭据统一驱动计费、Usage 与 Codex Apps 状态。
- 当前模型使用 ChatGPT OAuth 时，Usage 请求前主动刷新 token，启动 pane 使用 `/backend-api/wham/usage` 的权威 `plan_type` 显示 ChatGPT plan；使用 API key 或 bearer token 时显示 `API Usage Billing`，不展示 ChatGPT subscription usage。
- OpenAI 模式不再错误回退 Anthropic Usage；`/status` 的 Usage tab 在 ChatGPT OAuth 模式下展示 Codex limits、account、reset time 和 reset credits，在 API credential 模式下显示 OpenAI-specific unavailable 状态。

### 测试覆盖

- Terminal Tool、PTY session manager、shell resolution、Codex App mention、attachment 隔离、PromptInput completion、OpenAI auth 和 ChatGPT Usage focused tests 通过。
- `make release-check` 通过：`package.json` version guard、TypeScript、ESLint、missing imports/assets audit 和 `git diff --check` 均通过。
- `make build` 通过。
- tmux binary-side 验收确认：启动 pane 显示权威 `ChatGPT Pro`，`/status` Usage 成功加载 limits，`/mcp` 显示 `codex_apps` connected，输入 `@codex-app:` 可列出真实 Apps。

## 2026-07-16 - v2.1.201 - `/cd` 目录补全与 Effort 配置修正

### 版本状态

- 准备发布版本：`v2.1.201`。
- 本次发布覆盖 `v2.1.200` tag（`3fb49ec`）之后至 2026-07-16 的提交。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.201`。

### 关联提交

- `39124c5` — 2026-07-16 — `feat: add directory completion for /cd`
- `10ae12c` — 2026-07-16 — `update: effort fix`

### 变更内容

#### `/cd` 目录补全

- 为 `/cd` 命令接入仅包含目录的路径补全，并允许在命令后的路径参数为空时开始提示。
- 保持 `/add-dir` 原有行为：只有用户开始输入路径后才显示目录建议，路径以空白结尾时清除建议。

#### Effort 配置与显示

- 允许 `xhigh`、`max`、`ultra` 和 `ultracode` 写入 settings 并跨会话保留；`none` 与数字 effort 仍不持久化。
- `ultracode` 统一按 `xhigh` 作为 provider 映射输入：支持原生 `xhigh` 的 Anthropic 模型保留 `xhigh`，其他模型按既有能力回退；OpenAI 仍发送 `xhigh`。
- Effort 状态提示和请求后缀显示实际应用值，不再把 `ultra`、`ultracode` 等统一折叠为基础等级；同步修正 `/effort` 帮助、有效选项和 session-only 文案。
- 扩展 settings schema、Model Picker 初始化及 Anthropic/OpenAI effort 回归测试，覆盖新增持久化和映射行为。

### 测试覆盖

- 与 `v2.1.200` 相比共修改 10 个文件，新增 65 行、删除 51 行。
- `git diff --check v2.1.200..HEAD` 通过。

## 2026-07-16 - v2.1.200 - Workflow facade 官方契约与发布验收收束

### 版本状态

- 准备发布版本：`v2.1.200`。
- 本次发布覆盖 `v2.1.178` 后至 2026-07-16 的提交。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.200`。

### 关联提交

- `ac53549` — 2026-07-15 — `feat: enable Codex Apps by default`
- `3272f0b` — 2026-07-15 — `update: add restriction of tmux cli validation and type checks`
- `f48a1d8` — 2026-07-16 — `fix: align inline workflows with official contract`
- `60a8942` — 2026-07-16 — `fix: ignore empty workflow script paths`
- `ac8dbcc` — 2026-07-16 — `docs: update release readiness changelog`
- `a71396f` — 2026-07-16 — `release: prepare v2.1.200`

### 变更内容

#### Workflow facade 官方契约

- 对齐 official Workflow resolver：允许仅通过 `{ script }` 运行 inline workflow；顶层 `name` 保持 saved workflow selector 语义；输入优先级为 `scriptPath > name > script > plan`。
- official-style inline script 的运行名称和持久化文件名来自脚本内 `meta.name`；`{ name, script }` 先解析 saved workflow，再使用传入脚本覆盖执行内容。
- 修复空字符串 `scriptPath` 错误抢占有效 `name` 或 `script` 的问题，并增加输入归一化和权限预览回归测试。
- 更新模型可见工具说明，明确 `{ script }`、`meta.name`、首条未注释 `export const meta` 和参数优先级。

#### Codex Apps 与发布检查

- 默认启用 OAuth-only Codex Apps 集成，并保留 Apps 状态、偏好设置、MCP transport 和工具投影能力。
- 强化 tmux CLI 验收和类型检查约束；`make release-check` 统一执行 package version guard、TypeScript、ESLint、missing imports/assets audit 和 diff whitespace 检查。

### 测试覆盖

- `make release-check` 通过：`package.json` 保持 `0.0.0-dev`，TypeScript、ESLint、missing imports/assets audit 和 `git diff --check` 均通过。
- Workflow facade、DSL、script parser 和 script runtime focused tests 均通过。
- 最新 `built-claude` binary-side 验收确认：inline `{ script }` Workflow `2/2 agents · 28.8k tok done`；单 Agent `3 tool uses · 27.6k tokens` 完成；`/deep-research` `25/25 agents · 790.2k tok done`；`/code-review` `10/45 agents · 415.6k tok done`，且父 CLI 均恢复交互。
- Workflow stop 的自动化 lifecycle tests 已覆盖 killed notification、SDK `stopped` event 和 abort-aware fan-out；binary-side 验收确认同一 Workflow 从 `running` 转为 `killed`、两个子 Agent 同步停止、主 prompt 恢复交互且 Git 工作区无变化。

## 2026-07-15 - Effort 能力、Workflow 生命周期与 Codex Apps 集成

### 版本状态

- 非发布变更，未新增版本号；`Makefile` 仍保持 `2.1.178`。
- 本条目覆盖上次 CHANGELOG 更新提交 `a8961db`（2026-07-13）之后至 2026-07-15 的提交。

### 关联提交

- `388cded` — 2026-07-14 — `fix: harden agent workflows and effort handling`
- `7f2f1b6` — 2026-07-15 — `fix: align effort capabilities and workflow lifecycle`
- `1328492` — 2026-07-15 — `feat: add OAuth-only Codex Apps integration`
- `6c14f86` — 2026-07-15 — `fix: clarify inline workflow script contract`

### 变更内容

#### Provider effort 能力与 wire mapping

- 统一 CLI、SDK schema/runtime/generated types 和请求构造中的 effort 能力表达，保留内部 `ultracode` 编排模式，并按 provider/model 暴露实际支持等级。
- OpenAI compatibility 将 `max` 映射为 `ultra`、将 `ultracode` 映射为 `xhigh`；Anthropic 将 `ultra` 和 `ultracode` 映射为 `max`，并仅为支持的模型保留原生 `xhigh`。
- 修复 `CLAUDE_CODE_EFFORT_LEVEL=unset|auto` 仍可能补发默认 effort 的问题，并补齐 `--effort`、`/effort`、SDK capability 与 provider request 测试。

#### Agent 与 Workflow 生命周期可靠性

- 修复 Agent foreground/background continuation、progress/usage 聚合、summarizer ownership 和 terminal notification 顺序，避免重复消费 stream、重复摘要或 post-processing 失败反转已完成状态。
- failed/killed Agent 的 worktree cleanup 失败改为可见 warning，不再吞掉 terminal notification；completed、failed、killed 路径保留最终 usage。
- Workflow failed 路径补发 XML notification，killed 路径补发 SDK `stopped` event，并使并发 semaphore 感知 abort，停止后不再继续启动排队 Agent。
- 补充 inline Workflow facade 的模型可见脚本契约，明确首条语句必须是未注释的 `export const meta`、phase metadata 格式、`parallel()` thunk 用法以及 official-style 与 legacy DSL 的边界。

#### OAuth-only Codex Apps 集成

- 新增 Codex Apps 管理界面、OAuth 登录与偏好设置，支持 Apps 状态查询、信任确认、tool metadata/normalization、tool-set 管理及 MCP transport 配置。
- 将 Codex Apps 投影到现有 plugin/MCP 管理与 merged tools 数据流，补齐连接状态、启停、重连、工具展示和配置持久化。
- 新增 Apps auth、projection、preferences、status、tool normalization 和 tool-set 测试，覆盖 OAuth-only 边界及 MCP 工具转换行为。

### 测试覆盖

- 已运行 effort、OpenAI compatibility、Agent lifecycle、Workflow facade/DSL/parser/runtime focused tests，均通过；已运行 `bun run lint`、`git diff --check` 和 `make build`。
- 最新 `built-claude` binary-side 验收确认：并发 Agent `2/2` 完成；inline Workflow `2/2 agents · 40.4k tok done`；`/code-review` `8/45 agents · 192.2k tok done`；`/deep-research` `25/25 agents · 960.8k tok done`，且父 CLI 均恢复交互。
- Workflow facade 契约修复后的首次 inline 生成及 binary-side stop 验收因 API connectivity error 未进入调度阶段，不计入通过项；自动化 lifecycle tests 已覆盖 failed/killed notification、`stopped` event 与 abort-aware fan-out。

## 2026-07-13 - Agent 状态可靠性、provider effort 路由与文档整理

### 版本状态

- 非发布变更，未新增版本号；`Makefile` 仍保持 `2.1.178`。
- 本条目汇总 `v2.1.178` 后截至 2026-07-13 的提交，包括 Agent async lifecycle 收束与 tmux CLI 验收规范。

### 关联提交

- `e9f92dd` — 2026-07-09 16:38:19 +08:00 — `version update: v2.1.178`
- `13f7cec` — 2026-07-09 16:43:47 +08:00 — `fix: type error`
- `7a2b301` — 2026-07-10 21:43:56 +08:00 — `docs: plan agent progress count fixes`
- `6c2f287` — 2026-07-11 15:08:37 +08:00 — `update: agent token counts`
- `cebda16` — 2026-07-11 23:47:18 +08:00 — `update: fix bug of plugin uninstalled`
- `566b666` — 2026-07-12 01:55:54 +08:00 — `feat: route effort levels by API provider`
- `a4dcff6` — 2026-07-12 15:14:50 +08:00 — `fix: keep agent and UI state aligned with execution`
- `2ddc97f` — 2026-07-12 15:57:10 +08:00 — `update: fix claude openai effort converts`
- `56b91a6` — 2026-07-12 18:14:49 +08:00 — `update: refactor of documents folder`
- `4419da4` — 2026-07-12 20:35:00 +08:00 — `fix: make phase one state updates reliable`
- `27090b9` — 2026-07-13 — `fix: preserve async agent terminal state`
- `8932622` — 2026-07-13 — `docs: add tmux CLI validation skill`
- `de56c0d` — 2026-07-13 — `test: add tmux validation skill evals`

### 变更内容

#### Agent 进度、usage 与异步生命周期

- 重构 Agent progress tracker 和 token/tool-use 聚合，使 foreground、background、resume、nested agent 与 SDK task progress 使用一致的累计口径，并补齐主会话、Coordinator 和 task detail 的展示数据。
- 修复 foreground 转 background 时的执行与 UI 状态衔接，避免 continuation 重复消费 stream、重复启动 summarizer 或提前停止进度摘要；同一 agent stream 现在只启动一次 summarizer，并由最终 terminal path 负责停止。
- 完善 async agent terminal notification：completed、killed 和 failed 路径携带最终 token、tool-use 与 duration usage，notification 仅在成功入队后标记 `notified`，避免瞬时入队失败永久丢失通知。
- 将 agent 已完成后的 handoff classification、worktree cleanup 等 post-processing 失败降级为可见 warning，不再把已经完成的任务反转为 failed，也不向用户泄露内部 worktree 错误路径。

#### Agent、Workflow 与 UI 状态一致性

- 修复 AgentTool foreground/background continuation、nested depth 与 task state 更新顺序，确保实际执行状态、`LocalAgentTask`、任务列表和 Coordinator 展示保持一致。
- 改进 `TaskUpdateTool` phase-one 状态更新的原子性与失败处理，避免局部更新、retry/skip 残留状态或并发更新覆盖。
- 调整 Workflow detail model、snapshot 和 dialog 状态派生，统一 running、completed、failed、skipped 等状态和最近活动展示。
- 修复插件启停失败时的 UI 回滚与 plugin operation 状态更新，避免卸载或 toggle 失败后界面与实际插件状态分裂。

#### Provider effort 路由

- 将 effort 解析按 API provider 分流：Claude 与 OpenAI compatibility 分别执行各自支持的 effort 转换，补齐 `ultra` 等级在 provider 边界的降级与映射。
- 修复 Claude/OpenAI 请求构造中的 effort conversion，避免 OpenAI 专属值进入 Claude 请求，或在兼容转换中丢失用户选择。
- 同步 SDK schema、runtime types、settings types 与测试，使 provider-specific effort 行为在 CLI、SDK 和持久化配置中保持一致。

#### 文档结构与 CLI 验收规范

- 重组 `docs/` 为 `architecture`、`design`、`guides`、`research`、`archive` 等目录，归档历史 implementation records、plans、specs 和 test plans。
- 更新根 `README.md`、`docs/README.md` 及文档内部链接，补充 Agent progress、UI state 和 provider effort 可靠性设计记录。
- 新增 `tmux-cli-workflow-validation` project skill，明确 Agent、Workflow、slash command 与 TUI 必须通过最新 `built-claude`、脚本驱动 tmux、pane/debug log 和独立证据目录完成 binary-side 验收，禁止用 parent-side 同名工具替代证据。

### 测试覆盖

- 新增或更新 `LocalAgentTask.progress.test.ts`、`AgentTool.nesting.test.ts`、`foregroundProgressUpdate.test.ts`、`foregroundBackgroundContinuation.test.ts` 和 `asyncLifecycleOrdering.test.ts`，覆盖进度累计、nested agent、foreground/background handoff、summarizer 生命周期、terminal usage 与 post-processing warning。
- 新增或更新 `TaskUpdateTool.test.ts`、`LocalWorkflowTask.test.ts`、workflow detail snapshot 测试和 Coordinator status 测试，覆盖任务状态原子更新及 UI 派生一致性。
- 新增 `ManagePlugins.toggleFailure.test.tsx`、`pluginOperations.test.ts`，覆盖插件操作失败与 UI 回滚。
- 更新 `claude-effort.test.ts`、`openai-compat.test.ts` 及 effort 相关 schema/type 测试，覆盖 provider-specific effort 转换。
- 新增 `tmux-cli-workflow-validation/evals/evals.json`，覆盖 binary-side 证据边界、并行 slash command 验收和 Workflow→Agent→notification 链路。
- 已运行 `bun test src/tools/AgentTool/asyncLifecycleOrdering.test.ts src/tools/AgentTool/foregroundBackgroundContinuation.test.ts`，两个测试脚本均通过。
- 已运行 `bun run lint`、`git diff --cached --check` 和 `make build`，均通过；构建产物为 `./built-claude`。

## 2026-07-09 - v2.1.178 - Workflow official parity、OpenAI 兼容与发布准备

### 版本状态

- 准备发布版本：`v2.1.178`。
- 当前分支：`workflow-enhancement`。
- 本次发布覆盖 `v2.1.177` 后的提交：`6bee16b`、`0bca872`、`c4b9f7a`、`899769a`、`b5894b0`、`8f8cd56`、`359c7ec`、`0d0866a`、`9d60555`、`d44e93e`、`67640a2`、`c4daef4`、`69358a1`、`fbea91d`。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。
- `Makefile` 默认构建版本更新为 `2.1.178`。

### 关联提交

- `6bee16b` — 2026-07-06 01:40:05 +08:00 — `update: add agent no isolation and openai fix`
- `0bca872` — 2026-07-06 20:56:59 +08:00 — `update: improve workflow ultracode UX`
- `c4b9f7a` — 2026-07-07 00:41:43 +08:00 — `update: no pr Claude Code co Author`
- `899769a` — 2026-07-07 09:59:25 +08:00 — `update: align workflow runtime parity`
- `b5894b0` — 2026-07-07 14:38:23 +08:00 — `update workflow runtime resume parity`
- `8f8cd56` — 2026-07-07 16:06:13 +08:00 — `fix: align bundled workflow resume prompts`
- `359c7ec` — 2026-07-07 19:22:25 +08:00 — `fix: resume named workflow plans`
- `0d0866a` — 2026-07-07 20:54:12 +08:00 — `fix: print workflow completion output`
- `9d60555` — 2026-07-08 23:04:30 +08:00 — `update: official workflow impl`
- `d44e93e` — 2026-07-09 01:14:38 +08:00 — `fix: align workflow runtime parity`
- `67640a2` — 2026-07-09 01:17:36 +08:00 — `docs: update changelog since v2.1.177`
- `c4daef4` — 2026-07-09 12:27:02 +08:00 — `fix: keep workflow skip state consistent`
- `69358a1` — 2026-07-09 13:12:21 +08:00 — `docs: design workflow script meta parser parity`
- `fbea91d` — 2026-07-09 13:20:35 +08:00 — `fix: align workflow script meta parser`

### 变更内容

#### OpenAI compatibility 与 Agent/attribution 行为

- 修复 OpenAI compatibility 路径，补充 OpenAI compat 测试覆盖，确保相关请求/兼容处理在 OpenAI provider 下保持正确行为。
- 调整 AgentTool prompt/schema 中 isolation 相关提示，明确不需要隔离时不要传 `isolation`，避免 named agent / teammate routing 被错误导向 worktree subagent。
- 调整 attribution 设置字段与测试，移除 PR 场景中的 Claude Code co-author 相关默认表述。

#### Workflow ultracode UX 与任务状态展示

- 新增 workflow ultracode UX 改进计划文档，并更新既有 ultracode orchestration UX design。
- 改进 prompt input / ultracode orchestration 提示与消息处理，使 workflow/orchestration 模式的执行边界和用户提示更明确。
- 扩展 `LocalWorkflowTask` 与 workflow status formatting，展示 live agent、running/skipped/failed/completed 统计、recent activities 与 concurrency blocked 信息。
- 更新 WorkflowTool / WorkflowFacadeTool 相关测试和行为，配合 ultracode workflow UX 与 task detail 展示。
- 调整 OpenAI compatibility 测试与 ultracode orchestration 测试，覆盖 workflow/ultracode 的 prompt 和 routing 行为。

#### Workflow runtime resume parity

- 新增 workflow runtime parity 设计、规格与测试计划文档，明确 workflow resume cache、journal、session state、task list UI 与 binary-side 行为目标。
- 扩展 `LocalWorkflowTask` 状态模型，记录 workflow run id、script path、run args、events、results、agent controllers、live agent progress、pause/kill/resume 相关状态。
- 引入 workflow journal、resume cache、run sessions 与 feature flags，支持 completed agent 结果恢复、session 进度持久化、paused/killed/imported run 状态读取。
- 扩展 `WorkflowTool` / `WorkflowFacadeTool` 的 run/status/pause/resume 路径，支持 resumeFromRunId、named workflow resume prompt 与 bundled workflow resume prompt。
- 改进 declarative 和 script workflow runtime：记录 agent progress、completion output file、SDK task progress/terminated event、workflow notification，并在 foreground/background 执行路径保持一致。
- 修复 named/bundled workflow pause 后 resume prompt 格式，使 `/workflows` 和 task detail 中展示的恢复调用可直接复用。
- 修复 workflow completion output 打印与 notification，确保完成后输出文件和 inline notification 中包含 workflow result 摘要。
- 调整 WorkflowDetailDialog snapshot、formatWorkflowStatus、task list summary 等 UI 展示，使 running/paused/completed/failed/skipped 状态和 recent activities 更清晰。

#### Workflow official parity 收束

- 新增 official workflow parity 修复计划，整理 workflow script VM、agent resume cache、journal recovery、skip/retry、session persistence、task notification 与 official run import 的兼容修复路径。
- 对齐 workflow script VM 注入方式，使用 null-prototype sandbox 与 `codeGeneration` 限制，并通过显式 global 注入提供 `agent`、`parallel`、`pipeline`、`workflow`、`phase`、`log`、`budget` 和 `args`。
- 引入 script agent chain identity 与 ordered journal cursor，避免重复相同 prompt 或插入新 agent 后错误复用旧缓存。
- 增强 workflow journal JSONL 容错读取，跳过 malformed line，同时保留可恢复的 completed result。
- 对齐 workflow agent skip/retry abort reason，新增 `user-retry` / `user-skip` 常量与脚本 runtime retry/skip 行为。
- 完善 workflow run session persistence、`resumeFromRunId` 传递、official paused/killed 状态导入和 task notification XML escaping/truncation。
- 对齐 declarative workflow plan runtime 的 `user-skip` 行为：用户 skip agent 时不再将 phase/workflow 误判为失败，而是记录 `skipped` result 并允许 workflow 正常完成。
- 修复 `LocalWorkflowTask` skipped/retry 状态记录：`skipWorkflowAgent()` 现在按 logical index 清理旧 failed/result 状态并同步写入 task-level `results`，避免 UI/session 只在 phase 内看到 skipped 状态或 retry 后残留 failed 状态。
- 强化 workflow script VM：main/child official-script runtime 均禁用 string 和 WebAssembly code generation，并在 child runtime 中显式阻断 `eval` / `Function`。
- 强化 workflow script dry-run loader：official-script loader 同步禁用 string/wasm codegen 和 `eval` / `Function`，避免 child workflow 在加载阶段绕过运行时 VM 限制。
- 修复 script result 完成顺序：先序列化/校验 workflow script 返回值，再标记 task/session completed，避免 `BigInt` 等不可序列化结果导致 task completed 但 session failed 的状态分裂。
- 新增 workflow script meta parser 官方兼容性设计与实现计划，明确以 Claude Code `2.1.201` recovered parser 行为为对齐目标。
- 重写 workflow script `meta` 提取逻辑：改为 full-script Acorn module parse，要求首个 AST statement 为 `export const meta = { ... }`，并从完整 export declaration 之后截取 `scriptBody`。
- 对齐官方 `meta` literal 提取与 normalization 规则：仅允许纯 literal AST，拒绝 computed key、spread、sparse array、method/accessor、template interpolation、unary plus 与 reserved keys；`phases` 改为官方 loose filtering，非数组或无效条目会被忽略。

### 测试覆盖

- 新增/更新 `src/services/api/openai-compat.test.ts`，覆盖 OpenAI compatibility 修复。
- 新增/更新 `formatWorkflowStatus.test.ts`、`WorkflowFacadeTool.test.ts`、`WorkflowTool.test.ts`、`workflowScriptRuntime.test.ts`、`ultracodeOrchestration.test.ts`、`attribution.test.ts`、`workflowJournal.test.ts`、`workflowRunSessions.test.ts`、`workflowFeatureFlags.test.ts`、`runWorkflow.test.ts`、`LocalWorkflowTask.test.ts`、`src/tools/WorkflowTool/workflowScriptParser.test.ts` 等 workflow / OpenAI / AgentTool 相关测试。
- `workflowScriptParser.test.ts` 覆盖 official-style first statement 限制、pure literal 规则、scriptBody 截取、top-level await/return 与 loose `phases` normalization。
- `runWorkflow.test.ts` 覆盖 plan runtime `user-skip` 应完成 workflow 并记录 skipped result，以及 failed retry 后 user-skip 不残留 failed 状态。
- `workflowScriptRuntime.test.ts` 覆盖 child workflow VM codegen 限制与不可序列化 script result 的 failed 状态一致性。
- 已运行 focused AgentTool suite、`bun run lint`、`git diff --check`、`make build`，并完成 `built-claude` binary-side TeamCreate / Agent / SendMessage coordination smoke。
- 已运行 `bun test src/tools/WorkflowTool/runWorkflow.test.ts`。
- 已运行 `bun test src/tools/WorkflowTool/workflowScriptRuntime.test.ts`。
- 已运行 `bun test src/tools/WorkflowTool/workflowScriptParser.test.ts`。
- 已运行 `bun test src/tools/WorkflowTool/workflowDsl.test.ts src/tools/WorkflowTool/workflowScriptRuntime.test.ts src/tools/WorkflowTool/WorkflowTool.test.ts`。
- 已运行 `bun test src/tools/WorkflowTool`，结果 `0 fail`。
- 已运行 `bun test src/tools/WorkflowTool src/tasks/LocalWorkflowTask`，结果 `35 pass, 0 fail`。
- 已运行 `bun test src --isolate --path-ignore-patterns 'dist/**'`，结果 `140 pass, 0 fail`。
- 已运行 `make build` 生成 `./built-claude`，并完成 binary-side 交互验证：`deep-research` 完整完成 `25/25 agents`，`code-review` 在 clean diff 下正常完成并返回 `No changes found to review`。

## 2026-07-05 - v2.1.177 - AgentTool recover parity、goal 恢复与调试能力补齐

### 版本状态

- 准备发布版本：`v2.1.177`。
- 本次发布覆盖 `v2.1.176` 后的提交：`9103c69`、`004684c`、`25a2a25`、`8db03fa`、`d0fd6cf`、`fe737f3`、`0870f3d`、`f278a93`、`14424d7`、`909a5aa`、`af2bd7b`、`e2e22e0`、`4582129`、`1dfa5e3`、`f2b524e`、`ffd28d9`、`e37edc7`。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。

### 关联提交

- `9103c69` — 2026-07-04 17:03:24 +08:00 — `update: CN claude debug skill`
- `004684c` — 2026-07-04 17:22:55 +08:00 — `update: add feature testing reference`
- `25a2a25` — 2026-07-04 17:23:13 +08:00 — `update: add goal auto-clear support`
- `8db03fa` — 2026-07-04 17:52:56 +08:00 — `update: goal clear problem with prompt  as stop hook type`
- `d0fd6cf` — 2026-07-04 21:13:41 +08:00 — `docs: add agent upgrade design spec`
- `fe737f3` — 2026-07-04 21:31:41 +08:00 — `docs: add agent upgrade integrity gates`
- `0870f3d` — 2026-07-05 01:58:21 +08:00 — `update: cc recovered in 2.1.201`
- `f278a93` — 2026-07-05 13:12:43 +08:00 — `update: Agent tool plans`
- `14424d7` — 2026-07-05 13:45:28 +08:00 — `update: run Agents tools`
- `909a5aa` — 2026-07-05 14:17:18 +08:00 — `update: wrong run teammate mode`
- `af2bd7b` — 2026-07-05 16:38:39 +08:00 — `update: download official`
- `e2e22e0` — 2026-07-05 18:08:16 +08:00 — `update: appState with team`
- `4582129` — 2026-07-05 20:23:15 +08:00 — `update: add spec ultra code`
- `1dfa5e3` — 2026-07-05 22:02:05 +08:00 — `update: more clear spwan`
- `f2b524e` — 2026-07-05 22:20:21 +08:00 — `update: agent tool prompt`
- `ffd28d9` — 2026-07-05 22:40:33 +08:00 — `update: broderTitle uiName change to customed`
- `e37edc7` — 2026-07-05 23:15:56 +08:00 — `update: add uiname test`

### 变更内容

- 补充 Claude 调试技能中文流程与 feature testing 参考，明确 assistant-side / binary-side 分层、交互式验证、非交互式验证和代理流量调试证据要求。
- 新增 `/goal` 自动清理和 compact/session restore 相关恢复逻辑，确保 goal 状态、StopHook 和 slash command 结果在会话压缩、恢复与清理路径中保持一致。
- 引入 Claude Code `2.1.201` recover 产物作为 AgentTool 对齐参考，并补充 Agent upgrade design spec、integrity gates、recover parity 和 runAgent 参数生命周期计划文档。
- 重构 AgentTool agent type 解析、MCP 可用性检查、async lifecycle ordering 和 launch params 处理，补齐相关单元测试，降低 prompt/schema/工具状态变化对 Agent 启动路径的影响。
- 对齐 recover 201 的 AgentTool -> runAgent 参数消费：保留 `name`、`toolUseId`、`spawnDepth` 等 metadata，整理 `mode`/permission 语义、async progress payload 和 debug launch 参数。
- 整理 TeamCreate / Agent / SendMessage 协作路径：区分当前 caller 是否为 teammate 与当前 Agent 调用是否应 spawn teammate，补齐 in-process teammate background 限制和 missing team file 预检。
- 调整 AgentTool prompt/schema 中 `name`、`team_name`、`isolation` 描述，贴近 recover 201 行为，并明确 `isolation: "worktree"` 与 teammate spawn routing 的分支关系。
- 更新 AppState team context、process slash command/session restore 相关链路，为 team context 与 goal restore 协同提供状态承载。
- 调整 LogoV2 `uiName` / border title 展示，并新增 `uiName` 测试覆盖。
- 更新 `Makefile` 默认构建版本到 `2.1.177`。

### 测试覆盖

- 新增或更新 `src/commands/goal.test.ts`，覆盖 goal 自动清理、StopHook 和恢复路径。
- 新增或更新 `src/tools/AgentTool/agentTypeResolver.test.ts`、`agentLaunchParams.test.ts`、`agentProgressPayload.test.ts`、`asyncLifecycleOrdering.test.ts`、`mcpAvailability.test.ts` 和 `AgentTool.nesting.test.ts`，覆盖 AgentTool recover parity、metadata、MCP 可用性、async 生命周期和 teammate 限制。
- 新增 `src/tools/shared/spawnMultiAgent.test.ts`，覆盖 missing team file 在副作用前失败的路径。
- 新增 `src/components/LogoV2/uiName.test.ts`，覆盖自定义 UI 名称展示。
- 已运行 focused AgentTool suite、`bun run lint`、`git diff --check`、`make build`，并完成 `built-claude` binary-side TeamCreate / Agent / SendMessage coordination smoke；binary-side 验证确认当前 named Agent 若带 `isolation:\"worktree\"` 会按 recover 201 语义走普通 worktree subagent 分支而非 teammate spawn。

## 2026-07-02 - v2.1.176 - OpenAI auth 环境变量、发布构建与 npm 包装

### 版本状态

- 准备发布版本：`v2.1.176`。
- 本次发布覆盖 `v2.1.175` 后的提交：`b1203ec`、`f2950bd`、`3731b11`、`7ef23b5`、`bc613db`、`430ff83`、`ce0ac0b`、`33ab36c`、`05ee2e9`、`74525a6`、`93de121`。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。

### 关联提交

- `b1203ec` — 2026-06-30 12:44:13 +08:00 — `fix: serialize release workflow runs`
- `f2950bd` — 2026-06-30 12:48:12 +08:00 — `Revert "fix: serialize release workflow runs"`
- `3731b11` — 2026-06-30 18:09:19 +08:00 — `update: add create team agent restriction in prompt`
- `7ef23b5` — 2026-06-30 19:46:47 +08:00 — `Revert "update: add create team agent restriction in prompt"`
- `bc613db` — 2026-06-30 23:48:07 +08:00 — `update: remove bun build cache`
- `430ff83` — 2026-07-01 02:02:40 +08:00 — `update: production build`
- `ce0ac0b` — 2026-07-01 16:34:45 +08:00 — `update: test with 666 version`
- `33ab36c` — 2026-07-01 17:20:51 +08:00 — `update: update upstream as @esonhugh/claude-code`
- `05ee2e9` — 2026-07-01 18:11:51 +08:00 — `update: native to npm download`
- `74525a6` — 2026-07-02 00:45:12 +08:00 — `update: add reset button and status line with Openai account`
- `93de121` — 2026-07-02 01:13:34 +08:00 — `update: multi alias about openai api keys`

### 变更内容

- 调整 release workflow：在 tag 发布时执行 source checks、创建 GitHub Release、跨平台构建 binary、上传 release artifact、生成校验和，并准备/发布 binary-only npm package。
- 移除发布流程中的 Bun build cache 依赖，避免缓存状态影响 release 构建可复现性。
- 保持源码 `package.json` 版本为 `0.0.0-dev`，发布版本由 `v2.1.176` tag 注入到 `CLAUDE_CODE_VERSION`。
- 更新包名与 npm 下载链路为 `@esonhugh/claude-code`，并沿用 release workflow 生成平台包与主 launcher 包。
- 增加 OpenAI account status line 信息与 reset 按钮相关 UI 支持，便于查看和重置 OpenAI 登录状态。
- 调整 OpenAI auth 环境变量读取：`OPENAI_AUTH_TOKEN` 作为 auth token 入口，`OPENAI_API_KEY` 可覆盖 `~/.codex/auth.json` 中的 API key，随后再回退到本地 Codex 风格 auth 文件或 ChatGPT OAuth tokens。

### 测试覆盖

- 已运行 `bun src/utils/openai-auth-env.test.ts`，覆盖 `OPENAI_AUTH_TOKEN` 与 `OPENAI_API_KEY` 环境变量优先级。
- 已运行 `bun src/interactiveHelpers.openai-auth.test.ts`、`bun src/services/openai-oauth/refresh.test.ts`、`bun src/services/api/openai-refresh-client.test.ts`、`bun src/services/openai-oauth/storage.test.ts`、`bun src/services/api/openai-missing-auth.test.ts`，覆盖 OpenAI 自动登录、refresh、存储和缺失凭证提示路径。
- 发布前按 `.github/workflows/release.yml` 本地执行 source checks 与当前平台 build/package 验证。

## 2026-06-29 - v2.1.175 - bundled skills、WorkflowTool、goal/compact 与交互验证

### 版本状态

- 准备发布版本：`v2.1.175`。
- 本次发布覆盖 `v2.1.174` 后的提交：`32629b6`、`f5b9d42`、`8669631`、`4516ace`、`3c0a085`、`b770b78`、`4c6764e`、`0fdfe5f`，以及本次重新打 tag 前补充的 WorkflowTool AST parser 改动。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。

### 关联提交

- `32629b6` — 2026-06-29 00:36:52 +08:00 — `update: add bundle skill with workflows and interactive terminals`
- `f5b9d42` — 2026-06-29 01:55:36 +08:00 — `update: git ignores folder to correct`
- `8669631` — 2026-06-29 10:22:43 +08:00 — `stash: goal keeper after compact and interactive terminal + workflow prompt commit`
- `4516ace` — 2026-06-29 13:37:13 +08:00 — `update: fix hook failure in goal`
- `3c0a085` — 2026-06-29 15:16:45 +08:00 — `update: fix bug of compact with skill goal restored.`
- `b770b78` — 2026-06-29 19:37:08 +08:00 — `stash: update workflow tool fix`
- `4c6764e` — 2026-06-29 21:17:20 +08:00 — `update: optional run agent tool`
- `0fdfe5f` — 2026-06-29 23:10:31 +08:00 — `update: add tests and complete with lint / type fix`

### 变更内容

- 新增 bundled model-internal skills 注册链路，将 `interactive-terminal` 作为非用户直接调用的隐藏 skill 注入模型上下文，指导模型在多轮持久终端场景使用 `InteractiveTerminal`，在一次性 shell 或文件读取场景避免误用。
- 扩展 WorkflowTool 与系统提示，明确 `list`、`show`、`dry-run`、`run`、`status`、`pause`、`resume` 的使用边界；`run` 保持显式 opt-in，不由 `/workflows` 展示 UI 静默触发。
- 调整 `/workflows` 相关文档与 UI 行为定位，保持其作为动态 workflow 展示/管理入口，实际执行由独立 WorkflowTool/skill 路径承接。
- 新增 `/goal` 会话目标保持能力，并在 StatusLine 中展示 active goal；`/goal clear` 会清理 active goal 并注销对应 StopHook，避免清理后继续触发 stale verifier。
- 修复 compact 后 goal 与已触发 skill 上下文恢复问题，compact 流程会恢复 active goal 和必要 skill attachment，同时避免重复或陈旧 attachment 干扰可见消息。
- 调整 StopHook、attachment/null-rendering message、process user input/slash command、AppStateStore 等链路，配合 goal、compact、workflow 和 bundled skill 的会话态传递。
- 为 Agent tool prompt 增加可选 background agent 指引，区分需要即时结果的 foreground agent 与可异步执行的 background agent。
- 调整 `.gitignore` 与 `.claude/.gitignore`，避免本地 Claude 配置、缓存或验证产物误入版本控制。
- 新增 post-`v2.1.174` 交互式验证计划，按 `/claude-debug` 风格区分 assistant-side 与 binary-side，并覆盖 hidden skill、WorkflowTool、`/workflows`、`/goal`、`/compact`、background agent 与 `/loop` disable path。
- 修复 `src/commands/goal.test.ts` 中测试 mock context 使用 `never` 导致 `tsc --noEmit` 失败的问题，改为最小 `ToolUseContext` 结构。
- 将 workflow script meta 解析从正则前缀、手写对象边界扫描和 `Function` literal eval 改为基于 `acorn` 的轻量 parser；只解析 `export const meta` 的 literal object，不解析后续 workflow DSL body，并显式拒绝 spread、computed key、function、accessor、shorthand property、template interpolation 与 TypeScript 注解，避免 release ESM bundle 静态引入 `typescript`。

### 测试覆盖

- 新增或更新 `src/skills/bundled/modelInternalSkills.test.ts`、`src/tools/WorkflowTool/WorkflowTool.test.ts`、`src/services/compact/goalAttachment.test.ts`、`src/commands/goal.test.ts`、`src/commands/workflows/workflowsPage.behavior.test.ts`，覆盖 bundled hidden skills、WorkflowTool 行为、goal/compact attachment 恢复和 `/goal clear` StopHook 清理。
- 更新 `src/utils/processUserInput.processUserInput.test.ts`、`src/utils/ultracodeOrchestration.test.ts` 等相关测试，覆盖 prompt/slash command 与 workflow/orchestration 输入处理边界。
- 已运行 `bun test src/skills/bundled/modelInternalSkills.test.ts`、`bun test src/tools/WorkflowTool/WorkflowTool.test.ts`、`bun test src/services/compact/goalAttachment.test.ts`、`bun test src/commands/goal.test.ts`、`bun test src/tools/InteractiveTerminalTool/handlers/read.test.ts`、`bun test src/services/api/claude-effort.test.ts`、`bun test scripts/build.test.mjs`。
- 已运行 `bunx tsc --noEmit`、`bun run lint` 和 `make build`，均通过。
- 已运行 `bun test src/tools/WorkflowTool/workflowScriptParser.test.ts` 和 `bun test src/tools/WorkflowTool/WorkflowTool.test.ts`，覆盖轻量 meta parser 与 WorkflowTool official-script 路由。
- 已完成 `docs/test-plan/2026-06-29-post-v2.1.174-interactive-validation.md` 中的 binary-side 交互验证：`interactive-terminal` hidden skill 正反 prompt、WorkflowTool no-run/dry-run、`/workflows` display UI、`/goal clear`、`/compact` goal restore、background Agent prompt、默认 `/loop` 与 `CLAUDE_CODE_DISABLE_CRON=1` disable path。
- 已用 `built-claude --dangerously-skip-permissions --debug` 真实执行 `WorkflowTool(action=run)` smoke：`code-review` 完成，`deep-research` 已进入多阶段 agent 执行并推进到 fetch 阶段。
- 已运行 `bun run start --help` 复现 release CI 的 `Verify CLI help` 入口，确认轻量 parser 不再触发 `typescript` 包在 ESM dist 中访问 `__filename` 的启动失败。

## 2026-06-28 - v2.1.174 - CCH attestation、Claude 调试技能与终端读取压缩

### 版本状态

- 准备发布版本：`v2.1.174`。
- 本次发布覆盖 `v2.1.173` 后的提交：`f09eb15`、`7441b88`、`a89049c`、`abcb1fe`、`18b7fd0`、`771659e`、`c075e9c`、`352e71c`、`0e227b9`、`e812c5e`。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。

### 关联提交

- `f09eb15` — 2026-06-27 23:03:11 +08:00 — `update: log autocompact mode`
- `7441b88` — 2026-06-27 23:28:05 +08:00 — `update: auto remove cache in 1 days after release`
- `a89049c` — 2026-06-28 00:04:08 +08:00 — `update: remove debugging skill to a new skill`
- `abcb1fe` — 2026-06-28 00:22:24 +08:00 — `update: skills for debugging with AI API with http PROXY`
- `18b7fd0` — 2026-06-28 09:37:56 +08:00 — `update: proxy debugging traffic`
- `771659e` — 2026-06-28 12:27:52 +08:00 — `update: proxy to debug the cch problem`
- `c075e9c` — 2026-06-28 13:09:35 +08:00 — `update: correct activiate the CCH checksums in new claude code cli`
- `352e71c` — 2026-06-28 15:30:08 +08:00 — `update: debug scripts`
- `0e227b9` — 2026-06-28 15:35:39 +08:00 — `update: default send high effortlevel in query`
- `e812c5e` — 2026-06-28 18:35:42 +08:00 — `update: read terminal with tool compressed`

### 变更内容

- 新增本地 CCH attestation 计算与请求体 patch 逻辑，在 first-party provider 请求中将 `x-anthropic-billing-header` 的 `cch=00000` 占位替换为按请求体规范化后计算出的 5 位 hex checksum。
- 扩展 attribution header / first-party base URL 判定：支持 `CLAUDE_CODE_ATTRIBUTION_HEADER` 强制开启，支持 `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL` 将自定义 base URL 视为 first-party 调试目标。
- 调整默认 effort 行为：first-party provider 且未显式指定 effort 时默认发送 `output_config.effort = high` 并附带 effort beta header；OpenAI 与 Bedrock 路径不套用该默认值。
- 新增 `claude-debug` skill，将 tmux/InteractiveTerminal、`--print`、`--debug-file`、HTTP_PROXY/HTTPS_PROXY、SSE/WebSocket、透明代理与 MITM/CCH 请求调试流程从 `claude-analysis` 中拆出，明确源码/二进制分析与运行时调试的边界。
- 调整 `buildFetch` 请求处理，使 CCH patch 与 `x-client-request-id` 注入都仅在 first-party provider 路径启用；OpenAI、Bedrock、Vertex、Foundry 等 provider 不发送或修改相关 first-party 请求信息。

- 新增 Claude 调试脚本与参考文档，包括透明 HTTP/HTTPS proxy、MITM CCH runner、CCH summary 生成与测试脚本，用于对比 `official-claude` 与 `built-claude` 的请求形态、代理链路和 checksum 行为。
- 新增 CCH 请求形态 parity 报告、CCH checksum attestation 设计/实施计划，以及 InteractiveTerminal 输出压缩设计/实施计划文档。
- 调整 GitHub release artifact 保留策略，将 release 上传 artifact 的 `retention-days` 设置为 1 天。
- 在 auto compact 执行前记录当前 compact mode，便于区分 codex/native compact 路径的调试日志。
- 扩展 InteractiveTerminal `read` action：默认使用 `compact` 模式，支持 `full` 和 `save_file` 模式，并新增 `maxLines`、`maxLineChars`、`previewBytes` 控制项。
- 新增 InteractiveTerminal 读取输出压缩：折叠重复行与空行块、截断超长行、保留首尾上下文、按 UTF-8 字节安全截断，并返回压缩状态、原始/返回字节数、省略行数和省略字符数。
- 新增 `save_file` 读取模式，将完整终端快照写入工具结果目录并返回 compact preview，避免大段终端输出直接塞入工具结果。
- 将 recovered build 的 `AGENT_TRIGGERS` 设为默认 feature，使 `CronCreate`、`CronDelete`、`CronList` 及本地 scheduled tasks/`/loop` 相关链路默认进入构建产物；运行时仍可通过 `CLAUDE_CODE_DISABLE_CRON` 或 `tengu_kairos_cron` kill switch 关闭。

### 测试覆盖

- 新增或更新 `src/constants/system.test.ts`、`src/services/api/cchAttestation.test.ts`、`src/services/api/cchFetch.test.ts`、`src/services/api/claude-effort.test.ts`，覆盖 attribution header、CCH checksum/filter/patch、first-party fetch patch 边界和默认 effort 行为。
- 新增或更新 `src/tools/InteractiveTerminalTool/handlers/read.test.ts`、`src/tools/InteractiveTerminalTool/InteractiveTerminalTool.test.ts`、`src/tools/InteractiveTerminalTool/UI.test.ts`，覆盖 compact/full/save_file 读取模式、UTF-8 安全截断、重复输出压缩和 schema 默认值。
- 新增 `claude-debug` MITM CCH summary 脚本测试，覆盖调试摘要生成逻辑。

## 2026-06-26 - v2.1.173 - OpenAI device code 登录、compact 支持与提示/技能整理

### 版本状态

- 准备发布版本：`v2.1.173`。
- 本次发布覆盖 `v2.1.172` 后的提交：`54879b1`、`9eec95f`、`5b0f2cf`、`a3b6eb5`、`d349f92`、`8231132`、`2e6d153`、`ccaec8d`、`819e6b6`、`72f78dc`、`5af9c3e`、`2a88473`、`fbaf22c`、`6ab3024`、`f8c0839`、`3163c47`、`7109855`、`ab0b49a`、`cd3fd94`。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。

### 关联提交

- `54879b1` — 2026-06-22 00:19:40 +08:00 — `update: fix bug of effort level changes`
- `9eec95f` — 2026-06-23 02:39:44 +08:00 — `update: init auto compact`
- `5b0f2cf` — 2026-06-23 12:24:04 +08:00 — `update: ignore preflight check`
- `a3b6eb5` — 2026-06-23 12:29:31 +08:00 — `rollback: no block preflight check`
- `d349f92` — 2026-06-24 16:57:17 +08:00 — `update: retry OpenAI responses on server errors`
- `8231132` — 2026-06-24 17:03:45 +08:00 — `update: expand thinking beta model support`
- `2e6d153` — 2026-06-24 17:06:11 +08:00 — `update: add extractor in native and compact compare mem`
- `ccaec8d` — 2026-06-24 17:49:37 +08:00 — `update: claude code beta header CCH checksum`
- `819e6b6` — 2026-06-24 17:58:31 +08:00 — `update: auto download official claude`
- `72f78dc` — 2026-06-25 12:47:33 +08:00 — `update: no cyber risk`
- `5af9c3e` — 2026-06-25 12:50:45 +08:00 — `update: reuse the browser open`
- `2a88473` — 2026-06-25 14:29:34 +08:00 — `update: fix bug of code-review`
- `fbaf22c` — 2026-06-25 16:58:56 +08:00 — `update: skill design`
- `6ab3024` — 2026-06-25 17:00:45 +08:00 — `update: file location`
- `f8c0839` — 2026-06-25 17:15:42 +08:00 — `update: remove the shit skills`
- `3163c47` — 2026-06-25 20:28:53 +08:00 — `update: remove evals`
- `7109855` — 2026-06-25 23:35:58 +08:00 — `update: create skills for analysis claude`
- `ab0b49a` — 2026-06-25 23:53:08 +08:00 — `update: other prompt file content`
- `cd3fd94` — 2026-06-26 00:18:13 +08:00 — `update: correctly device code login mode in openai`

### 变更内容

- 新增 OpenAI/Codex device code 登录模式，在 `CLAUDE_CODE_USE_OPENAI=1` 且缺少凭证时可自动进入 OpenAI 登录选择，并支持通过 `https://auth.openai.com/codex/device` 输入一次性 code 完成登录。
- OpenAI device code 登录复用既有 OAuth token exchange、代理配置和 `~/.codex/auth.json` 存储路径；device code 请求与 token 轮询支持取消、超时和错误状态提示。
- 修复 OpenAI effort level 切换相关问题，并扩展 thinking beta model 支持范围。
- 增加 OpenAI Responses API 服务端错误重试，提升 OpenAI backend 临时错误下的请求稳定性。
- 新增/调整 auto compact、native compact 对比与 memory extractor 相关逻辑，支持 compact 行为分析与对照。
- 调整 WebFetch preflight 相关行为：尝试忽略 preflight 后回滚阻塞式 preflight 检查，避免不必要阻断。
- 增加官方 Claude 下载入口，便于本地 parity 验证使用固定来源的 `official-claude`。
- 调整 Claude Code beta header / CCH checksum 相关逻辑。
- 整理提示词、技能设计和技能文件位置，新增用于 Claude 分析的技能，移除不再需要的 evals 与无关技能内容。
- 复用已有 browser open 能力，避免重复实现浏览器打开路径。
- 修复 code-review 相关 bug，并补充 cyber risk 相关约束说明。

### 测试覆盖

- 新增或更新 OpenAI device code 登录服务和 UI 测试，覆盖 user code 请求、polling、完整登录、取消、错误路径和 `/login` device code 选项展示。
- 已运行 OpenAI OAuth service/UI 目标测试、登录可用性/退出/取消副作用测试，并执行 `make build` 验证本地产物。
- 已进行本地交互式 device code 登录验证：备份并删除原 `~/.codex/auth.json` 后，使用 `CLAUDE_CODE_USE_OPENAI=1 HTTPS_PROXY=http://127.0.0.1:7890 ./built-claude --dangerously-skip-permissions` 自动进入 OpenAI 登录，完成 device code 授权并确认 `~/.codex/auth.json` 以 `0600` 权限写入 `auth_mode: chatgpt` 与 token 字段。

## 2026-06-21 - v2.1.172 - OpenAI OAuth 登录、refresh 与 effort 兼容适配

### 版本状态

- 发布版本：`v2.1.172`。
- `package.json` 保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。

### 关联提交

- `9550411` — 2026-06-21 01:20:51 +08:00 — `update: basic impl for openai OAUTH workflow`
- `1fb2d5e` — 2026-06-21 02:11:07 +08:00 — `update: better login and copy`
- `d9cf837` — 2026-06-21 03:10:12 +08:00 — `update: OAuth better output and auth storage`
- `38d4e81` — 2026-06-21 13:23:39 +08:00 — `update: onExit or Cancel side effects`
- `89318e8` — 2026-06-21 14:56:34 +08:00 — `update: add APIKEY feature to use openai API`
- `3e1fe1b` — 2026-06-21 17:19:28 +08:00 — `update: CLAUDE.md to guide claude code`
- `b9216e7` — 2026-06-21 17:23:15 +08:00 — `update: skipWebFetchPreflight only work when it is false`
- `2b977f4` — 2026-06-21 17:44:34 +08:00 — `update: Uppercase first in favorite scope`
- `4547322` — 2026-06-21 20:24:50 +08:00 — `update: add access token refresher`
- `5429067` — 2026-06-21 20:47:47 +08:00 — `update: add effort level`

### 变更内容

- 新增 OpenAI OAuth 登录主流程，在 `CLAUDE_CODE_USE_OPENAI=1` 时将 `/login` 和启动引导切换到 OpenAI 登录体验。
- 新增 OpenAI OAuth PKCE 授权链路：本地 callback listener、授权 URL 构造、code exchange、浏览器打开、剪贴板复制和登录结果提示。
- 新增 `OpenAIOAuthFlow` 登录 UI，支持选择 ChatGPT OAuth、OpenAI API key 或退出；取消/退出时不会执行登录成功副作用。
- 新增 OpenAI auth 存储，兼容 Codex 风格 `~/.codex/auth.json`，支持 `auth_mode: "chatgpt"` tokens 与 `OPENAI_API_KEY` 两种模式。
- 新增 OpenAI auth 自动检测：启动时在 OpenAI provider 且缺少凭证时展示 OpenAI 登录流程，并补齐缺失凭证时的提示测试。
- 新增 OpenAI-compatible API client，将 Anthropic SDK 消息流适配到 OpenAI Responses API / ChatGPT Codex backend SSE。
- 新增 OpenAI auth 读取能力，支持从 `OPENAI_AUTH_TOKEN`、`~/.codex/auth.json` 的 `OPENAI_API_KEY` 或 ChatGPT OAuth tokens 解析 OpenAI 凭证。
- 新增 OpenAI OAuth token refresh 支持，仅在 `CLAUDE_CODE_USE_OPENAI=1` 且本地 `~/.codex/auth.json` 为 `auth_mode: "chatgpt"`、包含 `refresh_token` 时启用。
- 在 OpenAI-compatible API client 创建前执行 OpenAI OAuth refresh 检查；API key 模式不触发 refresh。
- OpenAI OAuth refresh 触发条件：access token JWT 距过期 5 分钟内、`last_refresh` 超过 8 天，或测试显式 `force`。
- OpenAI OAuth 登录与 refresh 请求复用 `https_proxy` / `HTTPS_PROXY` / `http_proxy` / `HTTP_PROXY` 代理配置。
- 增加 OpenAI Responses API effort 兼容：将 `output_config.effort` 映射为 `reasoning.effort`。
- OpenAI effort 支持 `none`、`low`、`medium`、`high`、`xhigh`；在 OpenAI 模式下 `max` 和 `ultracode` 归并为 `xhigh`。
- `/effort` 支持 `none` 和 `xhigh`，并更新参数提示为 `[none|low|medium|high|xhigh|max|ultracode|auto]`。
- `xhigh`、`none` 保持 session-only / OpenAI-only，不写入持久 settings；非 OpenAI provider 下不作为 Anthropic `output_config.effort` 发送。
- 调整 `/login` 可用性与命令注册逻辑，确保 OpenAI provider 下使用 OpenAI 登录，不执行 Claude 专属登录后刷新逻辑。
- 调整 WebFetch preflight 开关语义，仅当 `skipWebFetchPreflight === false` 时执行域名预检。
- 调整插件 favorite scope 展示文案，将 scope 首字母大写展示。
- 更新 `CLAUDE.md` 项目协作规范，并保留 workflow parity 相关说明到 `CLAUDE-workflow.md`。
- OpenAI auth 文件读写优先使用 `process.env.HOME`，再回退到 `homedir()`，保证测试隔离与运行时行为一致。
- 增加 OpenAI OAuth 登录设计文档、实现计划和登录 UX 计划文档，记录方案与后续改进路径。

### 测试覆盖

- 新增或更新 OpenAI OAuth 登录链路测试：`client.test.ts`、`storage.test.ts`、`clipboard.test.ts`、`OpenAIOAuthFlow.cancel.test.ts`、`openai-login-availability.test.ts`、`openai-login-cancel-side-effects.test.ts`、`openai-login-exit.test.ts`。
- 新增或更新 OpenAI auth 启动与凭证测试：`interactiveHelpers.openai-auth.test.ts`、`openai-missing-auth.test.ts`、`openai-auth-env.test.ts`、`bootstrap-openai.test.ts`。
- 新增或更新 OpenAI-compatible API 与 refresh 测试：`openai-compat.test.ts`、`openai-refresh-client.test.ts`、`refresh.test.ts`。
- 新增或更新 effort 测试：`effort.test.ts`、`utils/effort.test.ts`，覆盖 `none`、`xhigh`、`max` / `ultracode` 到 OpenAI `xhigh` 的映射。
- 已运行相关 `bun` 测试、`bun run lint` 和 `make build`；并使用本地 `~/.codex/auth.json` 做脱敏读取与强制 refresh 验证。


## 2026-06-20 - v2.1.171 - 子 agent 稳定性、会话命令热重载与目标状态展示

### 版本状态

- 准备发布版本：`v2.1.171`。
- 本次发布覆盖 `v2.1.170` 后的提交：`1f25623`、`42675ff`、`c8e5c36`、`99697ec`、`01426fe`、`5ad2d59`、`a2e0d35`。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。

### 关联提交

- `1f25623` — 2026-06-19 22:16:09 +08:00 — `add: plan and spec`
- `42675ff` — 2026-06-19 23:56:37 +08:00 — `fix: stabilize nested agents and reloadable session command`
- `c8e5c36` — 2026-06-20 02:05:37 +08:00 — `update: goal logical`
- `99697ec` — 2026-06-20 02:35:48 +08:00 — `update: fix goal clear without StopHooks`
- `01426fe` — 2026-06-20 02:37:04 +08:00 — `update: change goal set color`
- `5ad2d59` — 2026-06-20 02:56:03 +08:00 — `fix: set working directory clearly`
- `a2e0d35` — 2026-06-20 03:18:25 +08:00 — `update: reload skills`

### 变更内容

- 新增 `/cd` 会话命令和 cwd 变更工具链，支持在会话内清晰切换与展示工作目录，并让 slash command 处理流程能消费会话命令执行结果。
- 新增 `/reload-skills` 会话命令，支持运行时重载可用技能列表，并补齐 reload 后的消息提示和命令结果行为。
- 稳定嵌套 subagent 执行：增加 subagent 深度追踪、forked agent/session storage 传递和 nested agent 相关测试，避免嵌套 agent 行为失控。
- 调整 reloadable session command 与 `Tool` / `commands` 注册路径，补齐 `/cd`、`/reload-skills`、`InteractiveTerminal`、workflow runtime globals 等相关边界处理。
- 新增 `/goal` 状态栏与输入 footer 展示逻辑，重构 PromptInput footer 右侧区域，支持目标设置、清除、通知展示和 StatusLine 同步。
- 修复 `/goal clear` 不依赖 StopHooks 的路径，并调整 goal set/clear 的颜色状态展示。
- 修正 StructuredDiff 颜色处理中的边界问题，补齐对应测试。
- 新增 superpowers plan/spec 文档，记录 subagent `/cd`/`reload-skills` 与 goal statusline 设计。

### 测试覆盖

- 新增或更新 `/cd`、`/reload-skills`、`/goal`、slash command 处理、cwd change、StopHooks、StatusLine、PromptInput notifications、StructuredDiff colorDiff 相关测试。
- 新增或更新 `AgentTool` nested agent、subagent depth、forked agent/session storage、InteractiveTerminal、Workflow DSL/runtime globals 相关测试。

## 2026-06-18 - v2.1.170 - 官方插件 schema 名称兼容

### 版本状态

- 发布版本：`v2.1.170`。
- 本次发布覆盖 `v2.1.169` 后的提交：`7301267`、`2909b7c`。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。

### 关联提交

- `7301267` — 2026-06-18 15:25:16 +08:00 — `update: bypass validate official names`
- `2909b7c` — 2026-06-18 15:32:03 +08:00 — `update: i'm official`

### 变更内容

- 调整 plugin schema 校验中的官方插件命名规则，放宽/绕过官方名称相关校验，使本地恢复项目可以识别并接受官方插件命名形态。
- 更新官方插件 schema 相关判定逻辑，避免官方插件名称在本地校验阶段被误判为无效。

### 测试覆盖

- 本条目仅涉及 plugin schema 校验逻辑调整；本次 changelog 更新未额外运行测试或构建命令。

## 2026-06-17 - v2.1.169 - OpenAI/Codex 兼容、模型列表缓存与用量展示

### 版本状态

- 发布版本：`v2.1.169`。
- 本次发布覆盖 `v2.1.168` 后的提交：`4570878`、`9c94526`、`a9c6e4f`、`ee2e991`、`797938e`、`771318e`、`d652e8c`。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 tag/构建流程注入。

### 关联提交

- `4570878` — 2026-06-10 21:30:15 +08:00 — `update: add codex providers`
- `9c94526` — 2026-06-17 02:09:57 +08:00 — `update: changelogs for workflow life time`
- `a9c6e4f` — 2026-06-17 02:23:51 +08:00 — `update: fix lint and type bugs`
- `ee2e991` — 2026-06-17 20:17:00 +08:00 — `update: rebase to master and usage panel`
- `797938e` — 2026-06-17 20:46:11 +08:00 — `update: model list and cache problem`
- `771318e` — 2026-06-17 20:59:03 +08:00 — `update: learnt openai usage limit calc`
- `d652e8c` — 2026-06-17 21:01:43 +08:00 — `update: spilt usages`

### 变更内容

- 新增 OpenAI/Codex 兼容 provider 路径，补齐 OpenAI-compatible client、鉴权状态、模型字符串/provider 映射和相关状态显示。
- 增加 OpenAI-compatible 模型列表获取与缓存逻辑，修复模型列表缓存读取和 bootstrap 流程中的边界问题。
- 扩展 Settings Usage 面板，支持 Claude 与 ChatGPT/OpenAI 用量分流展示，并根据已学习的 OpenAI 用量限制规则估算状态。
- 将用量统计逻辑拆分为通用类型、Claude 用量和 ChatGPT/OpenAI 用量模块，降低 `usage.ts` 的职责集中度。
- 修复 workflow detail model、workflow command 测试、task/swarm model 相关 lint/type 问题。

### 测试覆盖

- 新增或更新 `bootstrap-openai`、`openaiModelOptions`、`usage`、`WorkflowTool` 与 workflow detail model 相关回归测试。

## 2026-06-17 - v2.1.168 - Workflow 状态生命周期与详情展示修复

### 版本状态

- 发布版本：`v2.1.168`。
- 本次发布覆盖 `378740d` 本身及其后的提交：`378740d`、`9985705`、`58c1592`。
- `package.json` 仍保持 `0.0.0-dev`；发布产物版本由 GitHub Actions/tag 流程注入。

### 关联提交

- `378740d` — 2026-06-16 21:16:13 +08:00 — `update: fix workflow status changes and lifetime cycle`
- `9985705` — 2026-06-17 00:47:24 +08:00 — `fix: correct workflow detail terminal state display`
- `58c1592` — 2026-06-17 01:54:41 +08:00 — `update: model status changes`

### 变更内容

- 修复 workflow status 与生命周期状态传播，补齐 paused、killed、completed 等终态在 `LocalWorkflowTask`、`WorkflowTool` 和 `/workflows` 页面中的一致性处理。
- 调整 workflow 运行流程的异步持久化与 session 生命周期处理，确保 agent 完成、workflow 终止和 terminal 状态能被详情视图稳定读取。
- 移除 workflow 列表与任务弹窗中的重复状态展示，避免同一 workflow 状态在不同 UI 层级中出现冲突或冗余。
- 修正 workflow detail terminal state 渲染，确保 killed workflow 在详情对话框和 snapshot 中以一致状态显示。
- 更新 workflow detail model/snapshot 的状态派生逻辑，补齐 completed agent、outcome 可见性和 model status 展示边界场景。

### 测试覆盖

- 新增或更新 `LocalWorkflowTask`、`WorkflowTool`、`/workflows` 页面、`WorkflowDetailDialog`、`workflowDetailModel` 和 `workflowDetailSnapshot` 相关回归测试。
- 本次 changelog/tag 准备未额外运行测试或构建；相关提交已包含对应测试变更。

## 2026-06-16 - Dynamic Workflows 运行时、恢复缓存与 UI 状态对齐

### 版本状态

- `package.json` 仍为 `0.0.0-dev`，本分支未引入正式发布版本号。
- 新增 `Makefile` 本地测试入口，当前 `VERSION := 2.1.666-test`，用于通过 `bun package:binary` 生成 `built-claude` 测试二进制。
- 本分支主要围绕 Claude Code `2.1.165` Dynamic Workflows 行为做兼容性和可观测性补齐；InteractiveTerminal 仍按独立功能验收，不并入官方 workflow parity 范围。

### 关联提交

- `2f15490` — 2026-06-14 21:32:42 +08:00 — `update: Workflow JS runtime detection, error process, resume cache persistence and runArgs injections`
- `4cc7c79` — 2026-06-15 17:27:24 +08:00 — `fix: align workflow runtime phase handling and child script resolution`
- `45949fa` — 2026-06-15 19:26:03 +08:00 — `update: fix outcome oversize`
- `81cf564` — 2026-06-15 20:27:40 +08:00 — `fix: Outcomes fix`
- `06a478a` — 2026-06-16 11:10:50 +08:00 — `update: build tool for test`
- `65f3bb3` — 2026-06-16 14:49:45 +08:00 — `fix: deep research with inputs`

### 变更内容

- 增强 `Workflow` facade 和 `WorkflowTool` 输入处理，补齐 inline script、`scriptPath`、saved workflow、`runArgs` 注入、child script 解析、workflow name 解析和 deep-research 输入传递路径。
- 扩展 JavaScript workflow runtime：增加脚本识别、错误处理、resume cache 持久化、phase 调度、DSL/spec 校验、runtime globals 和 structured workflow 相关测试覆盖。
- 对齐 workflow phase 与 agent orchestration 行为，新增 `workflowPhaseScheduler`，完善 fanout/concurrency、phase dependencies、root prompt、built-in workflow metadata 和 bundled workflow 定义。
- 重构 `/workflows` 详情展示：抽出 `workflowDetailModel`，调整 snapshot 渲染、agent/outcome 状态、oversize outcome 展示、空结果处理和 coordinator agent rows。
- 新增 task 状态与保留策略工具，补齐 `taskStatus`、`retention` 及对应测试，减少 UI 和持久化状态判断分散实现。
- 新增 `Makefile` 和 `.gitignore` 调整，提供本地 `built-claude` 构建/运行快捷入口，并更新 official parity agent 说明。

### 测试覆盖

- 新增或更新 `WorkflowFacadeTool`、`WorkflowTool`、`workflowDsl`、`workflowPhaseScheduler`、`workflowRuntimeGlobals`、`workflowSpec`、`workflowCommand`、`workflowDiscovery` 相关测试。
- 新增或更新 `/workflows` 页面模型、详情 snapshot、coordinator agent status、task retention 相关测试。
- 本次 changelog 更新未额外运行测试或构建命令。

### 代码审查后续关注

- workflow code-review 已确认若干后续 correctness 风险，主要集中在并行 agent 生命周期清理、pause/kill 状态传播、run session 异步持久化顺序、schema structured output 解析、saved workflow resume cache、zero-agent workflow 持久化和 `phase()` 依赖标签一致性。
- 这些风险尚未在本条目中修复，后续应优先补最小失败测试后再做 targeted fix。

## 2026-06-14 - Bun 迁移、InteractiveTerminal PTY 替换与 binary-only npm 发布准备

### 关联提交

- 待提交 — Bun 包管理迁移、Bun PTY driver、release workflow 与 npm launcher 发布准备。

### 变更内容

- 将工作区包管理和构建入口迁移到 Bun：新增 `bun.lock`，移除 `pnpm-lock.yaml` / `pnpm-workspace.yaml`，并将构建、打包、验证文档同步为 `bun run ...` / `bunx ...` 命令。
- 用 Bun 自带 `Bun.spawn(..., { terminal })` PTY/terminal API 替换 InteractiveTerminal 的 `node-pty` 后端，删除 `node-pty` 依赖、旧 driver、旧集成测试和 node-pty native prebuild 复制逻辑，解决 standalone binary 启动时找不到 `pty.node` 的问题。
- 清理 `scripts/` 目录，保留构建/打包/缺失导入审计/本地 CLI runner 和 build shims，删除 workflow probe、compatibility、deobfuscator 和临时测试用途脚本。
- 更新 GitHub Actions release workflow：使用 Bun 1.3.14 安装、类型检查、lint、audit、build、package，并在上传 release artifacts 前验证 packaged binary 的 `--version` / `--help`。
- 准备 npm binary-only 发布流程：主包 `@esonhugh/claude-code` 是非官方 Claude Code launcher；平台/架构 binary 拆分到 optional dependency 子包（如 `@esonhugh/claude-code-darwin-arm64`），npm 包不发布本仓库源码。
- 优化 README，明确本项目不是 Anthropic 官方 Claude Code 程序或官方源码分发，而是非官方启动器/恢复开发工作区。

### 验证

- `bunx tsc --noEmit --pretty false`
- `bun run audit:missing`
- `bun run build`
- `bun run start --version` / `bun run start --help`
- `CLAUDE_CODE_VERSION=2.1.165-dev bun run package:binary`
- `./dist/release/claude-code-v2.1.165-dev-darwin-arm64 --version` / `--help`
- `bun test src/utils/pty/bunPtyDriver.integration.test.ts`
- `bun test src/utils/pty/PtySessionManager.test.ts`
- `bun pm pack --dry-run` for the current platform binary subpackage and main npm launcher package.

## 2026-06-04 - 恢复源码整理、功能扩展与文档索引

### 关联提交

- `12c8153` — `update: add sourcemap and Ink debug workflow`
- `46da60f` — 2026-06-04 12:21:46 +08:00 — `update: add autonomous goal and marketplace controls`
- `40b54bc` — 2026-06-04 12:44:34 +08:00 — `upgrade: add extra dependency`
- `01ae965` — 2026-06-04 15:51:29 +08:00 — `chore: update, eslint updating and type guards`
- `d2b5348` — 2026-06-04 15:56:02 +08:00 — `update: fix linters`

### 变更内容

- 从 Claude Code `2.1.88` 分发产物的 source map 中恢复大量 `ts` / `tsx` 可读源码，并清理残留的内联 source map payload。
- 新增本地功能扩展：`/goal` 自主目标命令、Esonhugh Marketplace 默认高优先级源、插件 favorite scope、marketplace `autoUpdate` 控制，以及 Anthropic-bound telemetry 默认关闭策略。
- 新增 ESLint flat config、`lint` / `lint:fix` 脚本，并补齐 TypeScript ESLint、React ESLint、React Hooks ESLint、React/Bun/Node 类型依赖。
- 拆分恢复声明到 `types/` 下的聚焦声明文件，减少全局 stub，并使用真实包导出的类型替代可恢复的本地伪声明。
- 修复恢复源码中的 TypeScript 类型问题，重点收紧消息、工具、任务、插件、MCP、远程日志和 SDK/recovered 边界类型。
- 将早期 CLI fast-path 分发逻辑拆出到 `src/entrypoints/fastPathDispatch.ts`，并保持 `src/entrypoints/cli.tsx` 聚焦启动初始化与主入口加载。
- 修复 Commander debug-to-stderr 选项的无效短参数注册问题，确保 CLI `--help` 正常启动。
- 重整项目文档结构：将根 `README.md` 定位为项目目的与使用指南，新增 `docs/README.md` 作为阅读索引，重写构建与二次开发手册，并将 `docs/upgrade-plan.md` 调整为历史工作说明。
- 新增 `docs/claude-code-internals-index.md`，作为 Claude Code 启动流程、REPL 查询循环、工具体系、Agent / Subagent 生命周期和 Team / Swarm 协作模型的中文索引文档。
- 新增 source map 运行与调试脚本、VS Code Node 调试配置，以及 `CLAUDE_CODE_ALLOW_INSPECTOR` 显式本地调试开关，方便定位到恢复后的 TypeScript/TSX 源码。
- 在构建手册中补充 Ink/React 调试工作流，说明 integrated terminal、`patchConsole` 行为和现有 debug 日志通道的推荐用法。

## 2026-03-31 - 恢复工程初始化与安全策略限制处理

### 关联提交

- `4178dd7` — 2026-03-31 22:39:10 +08:00 — `Delete CYBER_RISK_INSTRUCTION`
- `554fb1f` — 2026-03-31 22:42:01 +08:00 — `更新说明`

### 变更内容

- 初始化 recovered Claude Code 工程结构，加入构建脚本、缺失依赖审计脚本、运行脚本、shim 模块和恢复后的源码文件。
- 删除或调整恢复源码中的 `CYBER_RISK_INSTRUCTION` 相关限制说明，并同步处理安全审查、策略限制、托管设置安全检查、Bash / PowerShell 安全处理、插件策略和 MCP instruction delta 等相关模块。
- 新增早期恢复工程说明文档，并整理 README 入口说明。

## 2.1.88 base

### 基线说明

- 基础版本：Claude Code `2.1.88`。
- 本仓库所有本地变更均以该版本的恢复源码为起点。
- 本条目固定保留在变更日志底部，不作为新增功能或日期记录。
