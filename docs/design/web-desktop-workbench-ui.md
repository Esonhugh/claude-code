# Claude Web / Desktop 多卡片悬浮工作台设计（#1807 / #1808）

## 1. 背景与目标

早期 `claude web` 与 Electron 桌面端沿用平板式全铺分割布局：侧栏顶部的 MCP / Skills / Plugins / Hooks / Memory 入口分散且全部挤在狭窄弹窗里；Cron 定时任务没有图形管理入口；协调者项目与本地文件夹、SSH 远端主机、临时对话在侧栏里缺乏清晰分组与位置标识。

本设计参考 Claude Desktop 与 Codex Desktop 的悬浮画布语言，在不破坏既有全部交互与快捷键的前提下重构 Web / Desktop 工作台：

1. **沉降导航轨 + 悬浮圆角主画布（Floating Multi-Sheet）**：顶层背景使用沉降桌面色 `--tray`，右侧主对话区、项目区、自定义与定时任务工作区均作为圆角悬浮卡片（`.app.wb-floating` 内各画布面板）承载，形成轻盈的桌面空间感。
2. **精简四段式左侧栏**：
   - 顶栏：品牌区 + 搜索切换（`Ctrl+K` 可展开，`Esc` 清空收起）+ 桌面端侧栏折叠按钮；
   - 主操作轨：`**New Conversation**`、`Schedule`、`Customization`；
   - 工作空间分区：`Pinned` → 可整体折叠的 `Projects`（直接按 **本地文件夹 / SSH 主机** 位置分组；同一位置下以 **四方块图标** 标识协调者项目与协调者会话、以 **对话框图标** 标识普通对话） → 可折叠的 `Recent Conversation`（临时/无归属对话）；
   - 底部：账号信息卡片 + `⚙` 设置快捷按钮。
3. **全画布管理工作区**：将分散的扩展弹窗统一收口为七分栏 `CustomizationView`（`#customize/<tab>`），并新增完整 CRUD 的 `ScheduleView`（`#schedule`）。
4. **零功能回退**：完整保留会话与项目的右键上下文菜单（快捷键 `U/P/R/C/B/E/A/D/S`）、悬停详情卡片、拖放分栏、三语国际化（`zh-Hans` / `zh-Hant` / `en`）与浅/深色 + 配色主题系统。

## 2. 视觉层次与设计 Token

在 `web/src/styles.css` 中，所有配色（Clay / Paper / Slate 等）和浅/深色外观均补充统一的工作台层次 Token：

- `--tray`：沉降式应用底色（左侧导航轨与主画布外围留白）；
- `--sheet` / `--sheet-soft`：圆角悬浮主卡片与次级面板表面；
- `--hairline` / `--hairline-strong`：1px 极细边界线；
- `--sheet-shadow` / `--rail-shadow`：轻柔悬浮阴影（高对比度与深色模式下自动收敛，避免脏灰晕染）。

## 3. 信息架构与组件划分

| 模块 | 文件 | 职责 |
| --- | --- | --- |
| 矢量图标集 | `web/src/components/Icons.tsx` | 统一提供 `PlusCircleIcon`、`ClockIcon`、`ToolboxIcon`、`BriefcaseIcon`、`CoordinatorGridIcon`（四方块）、`FolderIcon`、`FolderOpenIcon`、`ServerIcon`、`MessageIcon`、`GearIcon`、`PanelLeftIcon` 等 1.5px 线性图标 |
| 左侧导航栏 | `web/src/components/Sidebar.tsx` | 四段式导航、可展开/收起搜索框、可折叠 `Projects`（`data-section="pj"`，直接按本地目录/SSH 主机位置分组，本地目录展开/活跃时显示打开或绿色文件夹，目录 `+` 支持新建普通对话或预填路径新建 Coordinator 专项，行首以四方块图标区分协调者项目/会话与普通对话框会话）与 `Recent Conversation`（`data-section="temp"`）、桌面端侧栏折叠以及完整右键菜单 |
| 自定义工作区 | `web/src/components/CustomizationView.tsx` | 路由 `#customize[/<tab>]`，左分栏切换 `plugins` / `mcp` / `skills` / `hooks` / `mods` / `channels` / `memory` 七大标签，右侧全画布复用对应真实数据面板 |
| 定时任务工作区 | `web/src/components/ScheduleView.tsx` | 路由 `#schedule`，按目标项目/目录筛选、Cron 预设与 5 段表达式校验、新建/编辑/删除与一键“立即运行” |
| 后端定时任务接口 | `src/web/schedules.ts`、`src/web/webServer.ts` | 提供 `/api/schedules` CRUD，直接读写目标工作目录或项目下的 `.claude/scheduled_tasks.json`，支持工作目录信任与路径边界校验 |
| 路由与状态收敛 | `web/src/App.tsx` | 使用 `workbenchPage` 状态统一互斥门控 `StartPage` / `Chat` / `ProjectView` / `CustomizationView` / `ScheduleView`，同步 `location.hash` 并拦截 `/schedule`、`/plugins`、`/mcp`、`/skills`、`/hooks`、`/memory` |

## 4. `/api/schedules` 服务端契约

`src/web/schedules.ts` 复用 CLI 的 `src/utils/cron.ts` 与 `src/utils/cronTasks.ts`，保证 Web / Desktop 与 TUI `/loop` 共享同一份持久化数据：

- `GET /api/schedules`：聚合已配置工作区与项目目录中的 `.claude/scheduled_tasks.json`，附加 `human` 可读描述与 `nextRunAt` 时间戳，按最近即将触发时间排序；
- `POST /api/schedules`：校验 5 段 Cron 与提示词长度上限（`MAX_SCHEDULE_PROMPT_LEN = 8000`）、单目录上限（`MAX_SCHEDULES_PER_DIR = 50`）与目标目录信任边界，写入并返回新任务；
- `PATCH /api/schedules/:id`：原地更新 Cron 表达式、提示词或重复模式；
- `DELETE /api/schedules/:id`：按 `id` + `cwd` 移除任务并回写 JSON。

安全护栏：仅允许操作已注册的工作区 / 项目目录，拒绝路径穿越或未信任目录；所有写接口照常受 Web 安全模型（同源 Origin、Cookie/Stdio 认证、`Sec-Fetch-Site`）保护。

## 5. 右侧同级页签与交互式 `/config` 同步（#1811 / #1814）

在 #1808 悬浮工作台基础上，后续两项 PR 补齐了右栏扩展与前后端双向配置闭环：

| 变更 | 模块 / 接口 | 设计要点 |
| --- | --- | --- |
| `#1811` 右侧同级页签 | `MCP App` / `Mods`（`web/src/components/`） | 将 SEP-1865 MCP Apps 与 Mod 状态/面板入口升级为与 `Status`、`Tmux`、`终端` 同级的可编辑页签，保留首次挂载的检测数量 |
| `#1814` 设置收敛三页签与 3 作用域 `/config` | `Settings.tsx` `SettingsBody`/`ConfigTab`、`GET/PUT /api/ext/config`、`src/cli/configControl.ts` | 设置收敛为 `常规` / `用量` / `配置 (/config)`；彻底移除遗留 `WebSettings.features`（`/api/settings` 严格校验 `{ uiName?, daybreak? }` 并拒绝 `features`）；提供 **`Web 全局` / `Desktop 全局`**（`~/.claude/<web|desktop>/`）、**`项目共享`**（`.claude/settings.json`）、**`项目本地`**（`.claude/settings.local.json`）三档切换（绝不读写 CLI `~/.claude/`；无项目/工作区或 SSH 会话时禁用项目/本地；每行展示 `effectiveSource` 徽章与 `恢复继承`）；`常规 -> 界面名称` 与 `/config` 全控件本地草稿暂存，通过底部粘性保存栏 **`保存更改 (N)` / `放弃更改`** 批量落盘（保存前零写入）；引擎内置项译文与可读下拉选项（插件原文、`string[]` 编辑、`sensitive` 引导）、`model`/`teammateDefaultModel` 只读引导至 `/model`、移除 `autoUpdatesChannel`；共用 `list_config` / `set_config` / `sync_config`（支持 `scope`/`unset`/`entries`） |
| `#1814` 双向实时同步与进程内热重载（Hot Reload） | `system/config_changed`、`reload_auth`、`apply_session_config`、`SessionConfig.tsx`、`ProjectDialog.tsx`、`web/src/App.tsx` | 点击保存或聊天框 `/config key=value` 修改后刷新服务端缓存并经 `sync_config` 广播至所有运行中的本地会话与打开的设置弹窗（`promptSuggestionEnabled` 按会话经 `get_settings` 隔离，不再全局暂停；`light-*`/`dark-*` 主题变体与 `prefersReducedMotion` 经 `/api/info` 同步前端外观）；API Key / Provider / OAuth / 登出通过 `reload_auth`（配合 `syncHostAuthEnv` 与跨 Provider `model`/`effort`/`context_window` 及 SQLite `session_settings` 清理）进程内实时生效；`SessionConfigDialog`、`SessionProfiles`（`PATCH/DELETE /api/session-profiles/:id`）与 `ProjectDialog` 保持单一 **`保存`** 按钮，经 `apply_session_config` 原地热更新插件/MCP/Hooks/`allowedChannels`/协调者指令与子代理模型（本地子进程零重启，仅远端 SSH 会话回退进程重启）；`#customize` 切换技能或保存 Mod 源码广播 `reload_skills` / `reload_plugins` |
| `#1814` 服务端 Cron 守护进程 | `src/web/webServer.ts`（`cronSchedulers`）、`src/utils/cronTasksLock.ts` | 持久化非工作区目标目录，按路径加锁读写 `.claude/scheduled_tasks.json`，服务常驻期间到期自动拉起会话（复用 `spawnConfig` 并标记未读），退出时统一回收 |
| `#1814` 一键创建记忆与弹窗遮挡 | `POST /api/ext/memory`、Desktop `BrowserView` 遮挡联动 | `#customize/memory` 在 `CLAUDE.md` 不存在时提供一键创建；Electron 桌面端弹窗打开时自动隐藏原生 `BrowserView` 避免层级穿透 |
| `#1814` 高密度会话配置与 `#customize` 搜索 | `SessionConfig.tsx`、`ExtensionDialogs.tsx`、`styles.css` | `SessionConfigDialog` / `ProfilesDialog` 收敛为 4 枚单分区切换标签（`插件与 Mod` / `MCP 服务器` / `Channels` / `Hooks 与 Mod`，移除堆叠「全部」视图与折叠箭头，激活标签呈主题强调色高亮，带自定义圆点提示，每次仅渲染当前分区卡片）；非 Hooks 分区在条目 `>= 4` 或筛选中时显示搜索框与 `仅看已自定义 (N)`，配合 `恢复继承`、宽敞滚动容器（`min(380px, 46dvh)`）及 2 列 Channel 紧凑网格（`全选`/`清空` 与主题强调色复选框）；`McpBody`/`ChannelsBody` 超 4 项展示搜索框 |
| `#1816` / `#1817` 甜点区 `autocompact` 与九档上下文菜单 | `Composer.tsx`、`src/utils/context.ts`、`src/services/compact/`、`src/utils/analyzeContext.ts` | 三端模型菜单/滑块统一为 `auto -> 100k -> 128k -> 200k -> 272k -> 320k -> 400k -> 500k -> 1M`（未知窗口开放全档位）；1M 旗舰 `auto` 落入 `400k` 甜点档，重度静态前缀触发抬升时经 `resolveSessionAutoCompactWindow` 同步更新 `/context` 与右侧 `ContextPane` |

## 6. 验证矩阵

- **后端与前端单测**：`src/web/schedules.test.ts`、`src/web/webServer.test.ts`、`web/src/` 组件与三语键集一致性单测；
- **全量二进制 Playwright E2E**：`src/web/web.binary.test.ts` 覆盖起始页、侧栏分组/搜索/右键菜单、协调者项目、`#customize` 面板（Hooks/Skills/Memory 真实文件持久化）、`MCP App` 同级页签、交互式 `/config` 双向同步、桌面/手机键盘焦点与账号流程；
- **Electron 桌面 E2E**：`desktop/e2e.mjs` 及交互式工作台、图片分块上传与 Desktop over SSH 套件；
- **体积与静态检查**：`bun run lint`、`bunx tsc --noEmit`、`bun run build:web` 与 `scripts/check-web-size.mjs`。
