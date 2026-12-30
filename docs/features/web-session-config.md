# Claude Web 会话配置与配置方案

<!-- lang: zh-Hans -->

> 英文名：`web-session-config` · 领域：界面与交互 · [返回功能索引](README.md)

## 这是什么

[Claude Web](web-ui.md) 的每个会话可以单独决定加载哪些插件（含 Mod）、MCP 服务器、channel，以及是否运行 hooks，不改全局设置，其他会话不受影响。常用的组合可以存成“配置方案”，新建会话时在起始页选一个；项目的协调者也可以指定一个方案。

没有选方案、也没有自己设置的会话和以前完全一样：只按全局设置加载。

<details lang="en"><summary>English</summary>

> Name: `web-session-config` · Area: UI and interaction · [Back to index](README.md)

## What it is

Each [Claude Web](web-ui.md) session can choose which plugins (mods included), MCP servers and channels it loads, and whether hooks run, without changing the global settings or affecting other sessions. A combination you use often can be saved as a profile and picked on the start page for a new session; a project's coordinator can use a profile too.

A session with no profile and no settings of its own behaves exactly as before: it loads what the global settings say.

</details>
<details lang="zh-Hant"><summary>繁體中文</summary>

> 英文名：`web-session-config` · 領域：介面與互動 · [返回功能索引](README.md)

## 這是什麼

[Claude Web](web-ui.md) 的每個會話可以單獨決定載入哪些外掛（含 Mod）、MCP 伺服器、channel，以及是否執行 hooks，不改全域設定，其他會話不受影響。常用的組合可以存成“配置方案”，新建會話時在起始頁選一個；專案的協調者也可以指定一個方案。

沒有選方案、也沒有自己設定的會話和以前完全一樣：只按全域設定載入。

</details>

## 什么时候用

- 某个插件或 MCP 服务器只在一类任务里用，平时不想让它占上下文、拖慢启动。
- 一个 channel（比如 Telegram bot）只想让某个会话接收消息。
- 临时排查问题，想让一个会话不跑任何 hooks 和 Mod。

## 分步上手

**第 1 步：建一个配置方案。** 起始页输入框下方点“◇ 配置方案”菜单，选“管理配置方案…”，再点“新建配置方案”。填名称，然后逐项选择：每个插件、MCP 服务器和 hooks 都有“继承 / 开 / 关”三档，“继承”沿用全局设置，括号里写着全局现在是开还是关；channel 选“自选”后勾选要启用的几个。

**第 2 步：用方案新建会话。** 起始页“◇”菜单里选方案，菜单按钮上改为显示方案名，发出第一条消息时会话按这个方案启动。

![起始页选配置方案](images/web-session-config-picker.png)

**第 3 步：改一个会话的配置。** 左侧栏右键会话，选“会话配置”（按键 `C`）。弹窗上半部分换方案，下半部分是“本会话自己的设置”，覆盖方案里的同一项；设为“继承”的项沿用方案，方案里也没有的再沿用全局设置。底部一行“实际加载”是合并后的结果。

![会话配置弹窗](images/web-session-config-dialog.png)

弹窗底部统一为“保存”按钮：运行中的本地会话保存后通过进程内 `apply_session_config` 立即热重载生效（原地更新插件、MCP 服务器、Channels 与 Hooks，不重启子进程也不打断挂起审批）；远端 SSH 会话在空闲时以 `--resume` 重启（忙时等这一轮结束）；没在运行的会话保存后，下次启动时生效。

**第 4 步：给项目的协调者指定方案。** 项目设置（右键项目 → 项目设置）里的“协调者配置方案”决定协调者和它派出的任务加载什么。保存后运行中的本地协调者通过 `apply_session_config` 在进程内立即热重载生效（同步更新协调者指令、子代理模型/思考强度、插件、MCP、Channels 与 Hooks，无需重启进程）。

![项目设置里的协调者配置方案](images/web-session-config-coordinator.png)

## 合并规则

| 项 | 方案和会话自己的设置怎么合并 | 进程里怎么生效 |
| --- | --- | --- |
| 插件（含 Mod） | 按插件逐个覆盖 | `--settings` 里的 `enabledPlugins`，和全局的 `enabledPlugins` 按键合并 |
| MCP 服务器 | 按服务器名逐个覆盖 | `--settings` 里的 `sessionMcpServers`，只覆盖列出的服务器，其余按全局的启用 / 停用 |
| Channels | 整组替换：会话自选了就用会话的，否则用方案的，都没有就用新会话默认 channel（Channels 弹窗里设置） | `--channels` |
| Hooks | 会话的“开 / 关”覆盖方案的 | 关：`--settings` 里 `disableAllHooks: true`，只剩托管策略下的 hooks 和 Mod |

MCP 列表里是这个会话启动时报告的服务器；还没报告过的服务器（比如会话从未启动）可以在输入框里按名称添加。Mod 没有单独的开关，跟着所属插件开关。

针对多插件、多 MCP 服务器和多 Channels 场景，会话配置弹窗与配置方案编辑器提供：

- **顶部单分区切换标签（无堆叠「全部」视图）**：始终提供 4 枚单分区切换标签（`插件与 Mod (N)` / `MCP 服务器 (N)` / `Channels (N)` / `Hooks 与 Mod`），激活标签呈主题强调色高亮，存在自定义覆盖的标签右上带圆点提示，每次仅渲染当前选中的一个分区卡片（不再提供「全部」多卡片堆叠视图或折叠箭头）；
- **按分区过滤、计数与一键还原**：非 Hooks 分区在条目 `>= 4` 或正在筛选时自动显示按名称过滤输入框与 `仅看已自定义 (N)` 开关；各分区标题展示 `已改 K / Total` 或 `已选 K / Total` 徽标与 `恢复继承`，长列表使用宽敞滚动容器（`min(380px, 46dvh)`）；
- **2 列 Channel 卡片网格**：Channels 以 2 列紧凑卡片展示，支持单行截断悬停查看全名、`全选` / `清空` 批量操作与主题强调色复选框；`#customize` 的 MCP 与 Channels 面板在条目超过 4 项时同步提供搜索框。

## Channel 由哪个会话接收

同一个 channel 被几个会话同时启用时，消息只会到最后启用它的那个会话（bot 的消息由最新的轮询者取走）。Channels 弹窗的每一行显示“本会话正在接收消息”或“由「会话名」接收消息”，几个会话同时启用时再标出数量。

## 怎么运行的

- 配置方案和每个会话的方案、自己的设置存在 `~/.claude/web/projects.sqlite`（迁移第 8 步新增 `session_profiles`、`session_config` 表和项目的 `coordinator_profile_id`；删除方案时引用它的会话和项目回到“无”）。
- 会话启动时服务端把方案和会话自己的设置合并，生成一份 `--settings` JSON 交给 `claude -p` 子进程。一个进程只读第一个 `--settings`，所以 `claude web --settings <文件>` 的内容也合并在这份 JSON 里，会话的设置在上层。不改设置的会话照旧只带 `claude web` 自己的 `--settings`（有的话）。
- `sessionMcpServers` 只在 `--settings`（flagSettings）里生效，写在 `settings.json` 里不起作用。
- 接口：`GET/POST /api/session-profiles`、`PATCH/DELETE /api/session-profiles/:id`、`GET/PUT /api/sessions/:id/config`；新建会话的请求可以带 `profile_id`，项目可以带 `coordinator_profile_id`。

## 已知限制

- 编辑或删除配置方案（`PATCH/DELETE /api/session-profiles/:id`）会自动向引用该方案的运行中本地会话与项目协调者推送进程内热重载；远端 SSH 会话与未运行会话在下次重启或启动时生效。
- 协调者的任务和协调者是同一个进程，不能单独配置；在会话配置里改协调者会被拒绝，需要在项目设置里改。
- 恢复已有会话时沿用它存下的配置；从会话派生（fork）出的新会话不复制原会话的配置。

截图来自 `bun run package:binary` 产出的二进制，HOME 是临时目录，在 Chromium 里实际操作得到。
