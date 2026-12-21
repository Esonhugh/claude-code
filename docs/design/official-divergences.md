# 官方实现差异与有意偏离基线（Official Divergences）

本文档是 `Esonhugh/claude-code` 在执行官方 `2.1.3xx` parity 扫描、移植官方特性或审查 parity PR 时的**强制核对基线**（由 [CLAUDE.md](../../CLAUDE.md) 引用）。

仓库总体遵循 **“默认黑盒对齐官方，在核心原则与明确红线触线时坚决保持差异”** 的策略。未经维护者明确指示，任何后续 parity 改动不得将本文档明确保留的差异改回官方行为。

---

## 一、五大核心决策原则

1. **隐私零妥协与严格 1P 隔离**：不默认遥测、彻底清除对话上传/反馈通道、绝不向 Anthropic 泄露非 1P 会话（自定义网关 / OpenAI / Bedrock / Vertex / Foundry）的凭据或持久设备指纹。
2. **去 Anthropic 生态锁定，多 Provider / 第三方网关一等公民**：绝不引入会破坏第三方兼容网关、Bedrock / Vertex 或 OpenAI 路径的协议变更（最典型：`role: "system"` 会话中消息）；不依赖 GrowthBook 远程开关和 Anthropic 云端服务。
3. **通用个人 Agent 定位与实战效率优先**：定位是“通用个人 Agent”而非纯 Git 编码工具；以真实 benchmark 和可用性为依据做提示词瘦身、默认 effort、重试上限、缓存保护和内存/退出耗时取舍。
4. **权限提示下限“绝不比官方多问”，但守住 Fork 自有安全底线**：避免多余交互弹窗卡死自动化 Agent，同时保留 bypass-immune 的关键破坏防护与 `Tmux` 显式人工授权。
5. **务实工程边界，拒绝为私有依赖买单或伪造状态**：不打包 8.7 MB TypeScript 编译器进单文件产物、不移植官方私有 Bun API（`Bun.ant.CellSegmenter`）、不在缺少底层状态时伪造 MDM/远端策略错误码、不维护私有协议的独立 Agent SDK 分支包。

---

## 二、第一层：明确红线（绝不可被后续 parity PR 改回官方）

以下条款在多个 issue/PR 中被维护者明确标注为 `User decision` / `Owner decision` / `有意不对齐` / `Closing as not planned`，属于最高优先级不可回退项：

### 1. 隐私、遥测、反馈与 1P 边界
| 差异项 | 官方行为 | 本仓库坚持的实现 | 历史依据 |
|---|---|---|---|
| **彻底删除 `/feedback`、问卷与对话上传** | 提供 `/feedback`（`/bug`）、满意度/记忆/压缩问卷、挫败感检测及 `TranscriptSharePrompt` 上传至 Anthropic | 永久删除 `/feedback` 及 `FeedbackSurvey/` 代码；SDK `submit_feedback` 返回 `feedback_id: null`（`Feedback is not available in this build`）。“打开遥测并不意味着用户同意上传对话记录” | `#69`, `#81`, `#1533`, `#1535` |
| **遥测默认关闭 + 严格 `DO_NOT_TRACK`** | 1P 遥测、GrowthBook、BigQuery 指标默认开启 | 默认全关，必须显式 `CLAUDE_CODE_ENABLE_ANTHROPIC_TELEMETRY=1`；且 `DISABLE_TELEMETRY=1` / `DO_NOT_TRACK=1` / 非 1P 路径下强制关闭；禁止项目级 `.claude/settings.json` 劫持开启 | `#34`, `#47`, `#48`, `#254`, [telemetry.md](../features/telemetry.md#L38-L65) |
| **不提供内置 `privacy` / `telemetry` 插件** | 2.1.332 暴露 `cc-plugin-telemetry@builtin`、`cc-plugin-privacy@builtin` | 明确不跟进：不列举、静默忽略旧配置、`enable`/`disable`/`details`/`configure` 返回 `is not a built-in plugin`（exit 1）；隐私策略由内置逻辑硬强制 | `#208`, `#1659`, `#1660`, [mods.md](../features/mods.md#L238) |
| **严格 1P 隔离与指纹剥离（`isFirstPartyAnthropicSession`）** | 广发 OAuth profile、claude.ai MCP connectors、官方 MCP registry、Grove/referral、未认证 1P 补发；`metadata.user_id` 携带永久 `device_id`/`account_uuid` | 仅在 1P provider + 官方 `ANTHROPIC_BASE_URL` + 有效凭据时才允许访问 Anthropic 域；非 1P 剥离 `device_id`/`account_uuid`（只留 `session_id` + `CLAUDE_CODE_EXTRA_METADATA`）；禁止未认证 1P 重试与无 `user:profile` scope 时的磁盘队列死循环；新增 `claude reset-identity` | `#46`, `#47`, `#233`, `#1524`–`#1529`, `#1532`, `#1536`, `#1539` |
| **`claude plugin eval --publish-report` 永久不上传** | 上传 eval 报告到 claude.ai artifacts | 永久仅保留本地 HTML 报告，输出官方的 `"Publishing is unavailable…"` 提示 | `#1563`, `#1658`, [plugins-marketplace.md](../features/plugins-marketplace.md#L248) |
| **内置市场策略：默认仅使用 `Esonhugh-Marketplace`，移除内置 `anthropic-plugin-directory`** | 默认内置并拉取在线 `anthropic-plugin-directory`（`Built in (Anthropic Directory)`） | 彻底移除内置 `anthropic-plugin-directory`（既不在线拉取也不离线预置展示）；启动时仅默认安装 `Esonhugh-Marketplace`（`Esonhugh/Marketplace`，其 hooks 视同官方、自动安装状态键独立隔离避免污染同机官方 CLI），仅保留 `#1623` 对托管策略 `{"source": "pluginDirectory"}` 的被动 schema 兼容 | `#9`–`#15`, `#421`, `#1614`, `#1616`, `#1623`, `#1674`, `#1710`, [plugins-marketplace.md](../features/plugins-marketplace.md) |

### 2. 线协议与网关兼容性红线
| 差异项 | 官方行为 | 本仓库坚持的实现 | 历史依据 |
|---|---|---|---|
| **禁止会话中 `role: "system"` 消息** | 2.1.311–2.1.332 通过 `mid-conversation-system-*` beta 在 `messages[]` 中插入 `role: "system"` 承载 `# Environment`、延迟工具列表、`<total_tokens>`、hook 上下文及 `<task-notification>` | **多次 issue/PR 反复重申不移植**：环境信息保留在顶层 system prompt，后台任务通知与提醒统一留在 `role: "user"` 的 `<system-reminder>` 中，优先保障第三方兼容网关、Bedrock/Vertex 与前缀缓存稳定性 | `#409`, `#415`, `#418`, `#422`, `#461`, `#464`, `#469`, `#560`, `#1542`, `#1680`, `#1709` |

### 3. 模型自治与拒绝行为红线
| 差异项 | 官方行为 | 本仓库坚持的实现 | 历史依据 |
|---|---|---|---|
| **禁止 `refusal` 自动切模型重试（`switchModelsOnFlag`）** | 触发 `stop_reason: "refusal"` 时静默丢弃、发送 `system/model_refusal_fallback` 并自动切到降级模型重试 | 明确 `Closing as not planned`：不自动切模型，直接保留并暴露 refusal（不发 `system/model_refusal_fallback`） | `#412`, `#415`, `#1126`, `#1130`, `#1457`, `#1461` |
| **禁止自定义 `ANTHROPIC_BASE_URL` 网关自动降级模型** | 2.1.352 在自定义网关返回 400/404/422 模型不存在错误时，自动向旧代 `opus`/`sonnet` 同族模型静默降级重试 | 明确不移植：自定义 `ANTHROPIC_BASE_URL` 下 400/404/422 模型未找到错误直接原样透传，不自动回退到旧代 `opus`/`sonnet` | `#1761` |

### 4. 通用个人 Agent 定位红线
| 差异项 | 官方行为 | 本仓库坚持的实现 | 历史依据 |
|---|---|---|---|
| **彻底移除 `attribution` / `includeCoAuthoredBy`** | 支持通过设置自动给 commit/PR 追加 `Co-Authored-By: Claude` | 配置入口整体删除，禁止从设置注入 `Co-Authored-By` | `#427`, `#444`, `#445` |
| **Git 指令与 git status 默认关闭** | 默认向系统提示注入 Git 指令和仓库状态 | 定位为“通用个人 Agent，不限于 Git 仓库”；保留官方开关（`includeGitInstructions`），但**默认 `off`** | `#438` |
| **Plan Mode 默认关闭（`planModeAvailable`）** | Plan Mode 始终开启，且在 `Shift+Tab` 循环中 | 保留 `planModeAvailable` 门控并**默认关闭**，`Shift+Tab` 循环不含 Plan Mode | `#4`, `#55`, `#56`, `#418`, `#458`, `#968` |

### 5. 权限下限与 Fork 自有安全底线
| 差异项 | 官方行为 | 本仓库坚持的实现 | 历史依据 |
|---|---|---|---|
| **权限弹窗原则：绝不比官方多问** | 部分安全命令或沙箱内命令存在边界差异 | 维护者硬性原则：**“the fork must never ask more than official, because extra prompts stall agents.”**（如沙箱 auto-allow 下按 `#403` 直接放行 `python3 -c`、`X=1; echo $X`） | `#403`, `#763`, `#1343`, [sandbox.md](../features/sandbox.md#L165) |
| **保留 bypass-immune 的 Fork 专属安全防护** | 无 Tmux 工具；无针对 `~/.config`/`~/.codex`/`~/.bashrc` 的额外保护；部分嵌套/间接路径校验较松 | 明确保留（纳入发版检查）：(1) `bypassPermissions` 下仍保护 `~/.config`、`~/.codex`、`~/.bashrc` 与跨机 bridge 消息；(2) `Tmux` 交互输入拒绝启发式放行，即使 bypass 也需当前 session 一次显式人工确认；(3) Bash `deny`/`ask` 深入检查嵌套 AST，`Write`/`Edit`/`apply_patch` 联动遵守 `Read` deny，Windows UNC 路径拒绝 classifier 审批 | `#39`, `#51`, `#71`, `#1166`, `#1167`, `#1177`, `#1200`, `#1202`, `#1233`, `#1318`, `#1377`, `#1378` |
| **更安全的权限模式切换校验** | 关闭 auto mode 时 `updatedPermissions` 的 `setMode: "auto"` 仍可切入；pending `can_use_tool` 重评估默认关 | 禁用 auto 时拒绝 `setMode: "auto"`；开启 pending 权限重评估但不接受 classifier 自动放行 | `#50`, `#55`, `#56` |

---

## 三、第二层：强产品偏好与核心设计取舍

以下差异由维护者结合 benchmark 数据、日常使用痛点或特定工作流明确拍板，属于应持续维护的核心特性差异：

1. **Headless（`-p` / SDK）默认 effort 为 `high`（官方为 `medium`）**（`#1095`, `#1097`, `#1472`, `#1500`, [effort.md](../features/effort.md#L22)）：
   - SWE-bench Pro 分析显示 `medium` 容易在测试验证前提前收尾；交互模式保持 `medium`，无头模式默认 `high`。
   - 支持透传全量 `effortLevel`（含 `minimal` / `ultra` / fork 专属 `ultracode`）及任意 Agent `model` ID，不做官方 Claude 白名单静默改写（`#444`, `#447`, `#450`, `#571`, `#915`）。
2. **更精简的系统与工具提示词（较官方小约 21%）+ 独有收尾验证规则**（`#366`, `#418`, `#422`, `#475`, `#1041`, `#1095`, `#1111`, `#1113`, [prompt-context.md](../features/prompt-context.md#L67-L75)）：
   - 删减 Bash / Monitor 冗长描述、删去外部 `# Output efficiency` 与产品形态行、保留空 cyber-risk 指令，并新增“完成代码任务前跑现有测试并清理临时产物”的收尾规则。
   - **明确接受的权衡**：因静态前缀与官方不同，冷启动新会话不命中官方全局共享热缓存，换取多轮会话大幅省 token；`PR #1347`（同步官方 2.1.322 压缩摘要提示词）已主动关闭未合并。
3. **OpenAI / ChatGPT 路径的明确偏好**：
   - 默认 `openaiEditTools: "apply_patch"`，用 `apply_patch` 替代 `Edit`/`Write`（`#998`, `#999`, `#1159`）。
   - `apply_patch` **只触发逐文件 `Edit`/`Write` hooks**，刻意不触发整包 `apply_patch` 事件（`#1004`）。
   - ChatGPT Credits 保留小数并附加 `25 credits/USD` 参考折算（`#1359`）。
   - OpenAI 模型选择独立存于 `openaiModel` 而非 `model`，避免与同机官方 CLI 冲突（[openai-provider.md](../features/openai-provider.md#L198)）。
4. **记忆系统行为偏好**：
   - `memory.extraction` **默认 `off`**（`#306` 推翻 `#146` 的 `sessionEnd` 默认值，因为退出时“Saving memories…”卡 4–18 秒）。
   - `memory.extraction: "everyTurns"` **必须排除 channel 回合**，防止外部渠道输入污染记忆（`#1008`, `#1013`）。
   - `memory.sqlite` 开启时，自动召回**仅在会话首个用户输入和 `/compact` 后首轮触发**，后续交由模型调用 `Recall` / `Remember`，且不触发于 channel 回合（`#686`, `#687`, `#981`, `#1662`–`#1665`）。
5. **Code Mode 宽容恢复（`--resume` 不硬拒绝）**（`#1431`, `#1435`, `#1480`, [code-mode.md](../features/code-mode.md#L198)）：
   - 关闭 `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` 后仍允许 `--resume` 历史 Code Mode 会话（给提示并以普通工具继续），不照搬官方硬拒绝；也不因安装带 `tool.call` 的 Mod 而禁用 Code Mode，且不限制模型/登录方式。
6. **Channels 去门槛化与自研渠道开放**（`#651`, `#655`, `#739`, `#740`, `#754`, `#881`）：
   - 除非托管配置显式写 `channelsEnabled: false`，否则默认放开；支持第三方 provider、自研 channel 插件和声明 `claude/channel` 的普通 MCP 服务器；channel 回复工具永不藏入 ToolSearch。
7. **`--json-schema` 与 Stop Hook 上限的实战增强**（`#874`, `#1457`, `#1510`, [agent-sdk.md](../features/agent-sdk.md#L244)）：
   - `--json-schema` 催促重试上限保留 **8 次**（官方 1 次），帮助弱模型收敛结构化输出。
   - Stop hook 连续阻断达上限时，`result.result` 保留最后一条 assistant 文本（官方返回 `""`），防止 `--json-schema` 输出变空。
8. **Agent Teams 轮次省流优化**（`#1257`, [agent-teams.md](../features/agent-teams.md#L159-L170)）：
   - 维持官方 opt-in 开关（`#90`），保留 3 项折中优化：spawn 回执告知主控消息会自动送达、teammate 纯汇报 `SendMessage` 后直接结束本轮不额外调模型、空闲进程内 teammate 自动批准 shutdown 不唤醒模型。
9. **Advisor 去等级表 + 本地兜底**（`#1372`, `#1375`, `#1388`, `#1391`, `#1393`, [advisor.md](../features/advisor.md#L117-L210)）：
   - 由本地 `CLAUDE_CODE_ENABLE_EXPERIMENTAL_ADVISOR_TOOL=1` 控制（不走 GrowthBook）；移除官方 `ADVISOR_RANKS` 配对表，任何 `/model` 模型均可互为 advisor；服务端/网关拒绝 advisor beta 时自动回退为本地客户端执行的 `advisor` 工具。
10. **其他明确的用户拍板项**：
    - `compact.keepRecentRatio` 严格 **opt-in**，且**不移植** `dsh` 式的工具结果头尾截断（会破坏压缩后 Read 恢复，`#1258`, `#1259`）。
    - **不维护独立 fork Agent SDK 包**，通过 `pathToClaudeCodeExecutable` 直接兼容官方 TS/Python SDK（`#199`, [agent-sdk.md](../features/agent-sdk.md#L70-L78)）。
    - **不移植 `--system-prompt-snapshot`**（`#482`, `#485`）；**不限制第三方插件使用 `claude-*` 命名**（`#877`）；独立单文件二进制抑制官方对 `~/.local/bin` 的误报警告（`#663`, `#668`, `#679`）；Skill over MCP 默认开启（`#1634`）；Bash `!` 模式保留 `compgen` Tab 补全（`#782`）；保留无 10 分钟后台命令强杀限制（`#447`, `#458`）；`--permission-mode` 选项保留既有顺序而非字母序（`#450`）；`PR #1349`（`--debug` 脱敏自定义 MCP header）不跟进（`#1348`）。

---

## 四、第三层：有意的架构与实现机制差异

目标与官方相同或相近，但出于工程成本、跨平台/无私有运行时、安全性或本地化考量，刻意采用不同实现或明确不移植：

| 模块 | 官方实现 | 本仓库有意差异实现 | 依据 |
|---|---|---|---|
| **GrowthBook 门控** | 在线拉取 `tengu_*` 决定 GA 特性开关 | GrowthBook 默认关闭，用静态 `LOCAL_GA_DEFAULTS` 承接官方 GA 默认值，实验特性改用本地环境变量 | `#28`, `#34`, `#35`, `#221`, `#330` |
| **Code Mode 执行隔离** | 进程内 VM + AST 步进探针与 sealer；独立 `EvalTool` 复制权限/hook 逻辑 | 专用 **Worker + `vm`** 隔离（`worker.terminate()` 中断，代价是超时/Esc 后重建上下文丢失脚本变量）；内部工具调用直接复用 `runToolUse(replScriptCall: true)` | [code-mode.md](../features/code-mode.md#L192-L206), [plan/code-mode.md](../plan/code-mode.md#L33-L79) |
| **Mods `.ts` hook 类型检查（TS7006）** | 内嵌 TypeScript 编译器子进程检查 `.ts/.tsx/.mts` | **刻意不移植**，避免单文件二进制膨胀 8.7 MB；文档指引作者用 `tsc -p` | `#1408`, `#1542`, [mods.md](../features/mods.md#L540) |
| **Hooks `CLAUDE_CODE_CHILD_NOTES_DIR`** | 子会话写入、父会话读取并维护内部 dataflow 账本 | 仅创建 `0700` 目录并透传环境变量（保持 hook 环境一致），**刻意不移植读写与账本** | `#1472`, `#1479`, `#1500`, `#1509`, [hooks.md](../features/hooks.md#L240) |
| **Hooks 杂项差异** | `Bun.ant.CellSegmenter` 字素宽度截断；`PreModelSwitch` 为 plan mode 跑两次；超时 hook 发 `SIGTERM`；`MessageDisplay` 逐行刷新 | 不移植 `Bun.ant.CellSegmenter`（公开 Bun 无此 API）；`PreModelSwitch` 只跑一次；超时 hook 发进程组 `SIGKILL`；`MessageDisplay` 每完成文本块触发一次 | `#1306`, `#1472`, `#1515`, `#1540`, [hooks.md](../features/hooks.md#L208-L259) |
| **网关 ToolSearch 兼容** | 非官方 `ANTHROPIC_BASE_URL` 直接禁用 ToolSearch；有 sticky wire-shape 与 `"held_off"` 持久化 | 网关上默认启用原生 ToolSearch，被拒时重试一次关闭（不保留 sticky/held_off 状态）；网关跑非 Claude 模型时自动内联工具定义 | `#142`, `#228`, `#236`, `#1073`, `#1078`, [prompt-context.md](../features/prompt-context.md#L59-L65) |
| **API 容错与上下文默认值** | 400/422 逐个剥离 beta 重试；流中断续写提示；未知模型按 1M 上下文 | 不剥离 beta 重试；流中断改用非流式重发；未知模型默认 200k；支持全平台无 `isAnt()` 限制的 `CLAUDE_CODE_MAX_CONTEXT_TOKENS` 与 `CLAUDE_CODE_RETRY_WATCHDOG=1` 无人值守重试 | `#1007`, `#1468`, [request-resilience.md](../features/request-resilience.md#L79-L120) |
| **MCP Apps 载荷与回调页** | `structuredContent`/`_meta` 1 MB / 8 MB 上限；回调页内联 `woff2` 字体 | **不设 1 MB / 8 MB 上限**（直通转发）；OAuth 回调页改用系统字体栈 | `#1120`, `#1121`, `#1667` |
| **插件/市场/评估细节** | `command` 插件每会话后台重跑；`plugin eval` 固定暴露 `Glob`/`Grep` 并删临时 trace；Archive 含 MDM `remote_policy_unconsented`；缓存 `.in_use` 每日清扫与 v5 存储 | `command` 插件仅在 `plugin update` 重跑（`#890`）；`plugin eval` 仅在 `allowed_tools` 指定时暴露 `Glob`/`Grep` 且保留 `traces/`（`#1563`, `#1658`）；不伪造无后端支撑的 MDM 状态（`#1668`, `#1709`）；跳过每日 sweep 与 v5 迁移（`#1652`） | `#890`, `#1563`, `#1652`, `#1658`, `#1668`, `#1709` |
| **内置 `bfs`/`ugrep` 降级** | 强假设内嵌 `bfs`/`ugrep` | 编译产物内嵌，但源码运行或预构建下载失败时平滑回退到独立 `Glob`/`Grep` 工具 | `#238`, `#327`, `#347`, `#1360` |
| **永久不移植的官方私有/云端特性** | `--cloud`, `--desktop`, `--remote-control`, `--teleport`, `ultrareview`, `BRIDGE_MODE`, `ReportFindings`, FleetView `claude` agent, `connector_text`/`thinking.display:"updates"`, `isAnt()` 专属功能 | 明确列为长期 Non-Goals，编译期剔除或直接省略；不复制官方已知缺陷（如 `/memory` 双 `❯`、非 TTY `claude purge` 卡死） | `#230`, `#258`, `#334`, `#341`, `#384`, `#415`, `#421`, `#447`, `#482`, `#507`, `#1389` |

---

## 五、反向边界：不接受随意偏离、必须回归官方的场景

除上述有意差异外，以下历史 revert / 回调案例明确了**不得随意偏离官方**的区域：

| 案例 | 经过 | 体现的边界规则 |
|---|---|---|
| **Subagent 视图回到底部药丸（`#261` → `#264` → `PR #269` revert）** | `#264` 曾偏离官方在子 Agent 视图展示跳转按钮，随后要求 **revert `#264`** 恢复官方 `hidePill: !isMain` | 非功能刚需的 TUI 细枝末节视觉偏离应回归官方 |
| **Agent Teams 默认开启（`#67` → `#68` → `#90` 回调）** | `#68` 改为无条件开启，随后 `#90` 回调回官方 opt-in（`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`） | 实验性多 Agent 机制维持官方 opt-in 门槛 |
| **Skill 列表描述截断 512 字符（`#1113` → `#1119` 恢复 1536）** | `#1113` 将 skill 描述上限压到 512 后截断了 12/47 个真实 skill 路由说明，随即 `#1119` 恢复官方 1536 上限 | 提示词瘦身不能以破坏真实 skill/工具路由准确率为代价 |
| **自造 `WorkflowTool`（`#125` 删除）** | 删除早期自造的多 action `WorkflowTool`，统一回官方单入口 `Workflow` | 已有官方对应抽象且无本质冲突时，不另起炉灶 |
| **配置文件与官方 CLI 同机共存（`#913`–`#915`）** | 主动对齐官方 2.1.318+ 的 `settings.json` 迁移键与每模型 effort 键 | 共享 `~/.claude` 下的通用配置 schema 优先与官方共存兼容 |
| **安全边界对齐官方（`#316`, `#469`, `#1228`, `#1243`）** | 采纳官方丢弃邮箱 `mode_set_request` 防伪造、对齐 `PreToolUse continue: false` 与 Mods 交互、对齐 directory marketplace 路径穿越防护、Web Hooks 弹窗保持只读 | 安全防线与插件/hook 契约优先向官方看齐 |

---

## 六、PR 与 Parity 审查核对规则

做官方 `2.1.3xx` parity 扫描或审查 parity PR 时，凡试图将下列行为“改回官方”的改动，未经维护者明确批准一律直接拦截：

- 遥测默认开启、`/feedback`、问卷或对话上传通道
- 默认内置/展示或在线拉取 `anthropic-plugin-directory`（默认仅使用 `Esonhugh-Marketplace`）
- 会话消息数组中插入 `role: "system"`
- `refusal` 自动切模型重试，或自定义 `ANTHROPIC_BASE_URL` 网关 400/404/422 模型未找到时自动降级到旧代 `opus`/`sonnet`（`#1761`）
- Git 指令或 `Co-Authored-By` / `attribution` 默认注入
- `planModeAvailable` 默认开启
- Headless（`-p` / SDK）默认 effort 从 `high` 改为 `medium`
- Stop hook 8 次重试 / 保留末轮 assistant 文本，或 `--json-schema` 8 次上限
- Code Mode `--resume` 硬拒绝或与 `tool.call` Mod 互斥
- Channels 无差别封禁或将 reply 工具藏入 ToolSearch
- Bypass 模式下的额外防护（`~/.config`/`~/.codex`/`~/.bashrc`、`Tmux`、AST 嵌套权限）被削弱，或普通安全命令增加比官方更多的权限弹窗
- 专有云端/1P 服务端强依赖特性（`--cloud`、`--desktop`、`--remote-control`、`--teleport`、Desktop GPU Shader 播放器等）以及内嵌 8.7 MB TS 编译器子进程
