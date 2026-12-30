# Claude Web 界面导览

<!-- lang: zh-Hans -->

> 英文名：`web-ui-tour` · 领域：界面与交互 · [返回功能索引](README.md)

## 这是什么

按一次真实操作的顺序，一步一张截图走一遍 `claude web` 悬浮多画布工作台：从全新起始页进入对话、切到全画布 **自定义（Customization）** 与 **定时任务（Schedule）** 工作区、确认命令、看状态与可视化上下文、派后台 agent、回合中途插话、开终端、跑 workflow、评论文件，最后建一个 Coordinator 项目让协调者分派任务。每一步只讲看到了什么、怎么操作；完整的参数、按键和安全模型见 [Claude Web](web-ui.md) 和 [Claude Web 项目](web-projects.md)。

<details lang="en"><summary>English</summary>

> Name: `web-ui-tour` · Area: UI and interaction · [Back to index](README.md)

## What it is

A walk through the `claude web` floating multi-sheet workbench in the order of a real session, one screenshot per step: from the redesigned StartPage and full-canvas **Customization** and **Schedule** views, to editing code, approving commands, checking Status & visual Context, messaging background agents, interjecting mid-turn, using the terminal, running workflows, commenting on files, and orchestrating parallel tasks in a Coordinator project. Each step focuses on what you see and do; for full options, keys, and the security model see [Claude Web](web-ui.md) and [Claude Web projects](web-projects.md).

</details>
<details lang="zh-Hant"><summary>繁體中文</summary>

> 英文名：`web-ui-tour` · 領域：介面與互動 · [返回功能索引](README.md)

## 這是什麼

按一次真實操作的順序，一步一張截圖走一遍 `claude web` 懸浮多畫布工作台：從全新起始頁進入對話、切換全畫布 **自訂（Customization）** 與 **定時任務（Schedule）** 工作區、確認命令、看狀態與視覺化上下文、派後台 agent、回合中途插話、開終端、跑 workflow、評論檔案，最後建一個 Coordinator 專案讓協調者分派任務。完整的參數、按鍵和安全模型見 [Claude Web](web-ui.md) 和 [Claude Web 專案](web-projects.md)。

</details>

## 什么时候看

- 第一次用 `claude web` 或 Electron 桌面应用，想先熟悉新的悬浮多画布布局与各个入口。
- 想找某个功能在界面上的位置，比如“定时任务”“自定义 7 分栏”“立刻发送”、终端抽屉、文件评论、任务看板。

## 分步导览

**第 1 步：全新悬浮起始页与左侧工作台导航。** `claude web` 打开的第一页采用悬浮多画布设计：左侧悬浮栏顶部是品牌、搜索切换（`Ctrl+K`）与桌面端收起按钮；主导航依次是 **新对话**、**定时任务**（带任务数徽标）和 **自定义**；下方是整体可折叠的 **项目**（将带四方块图标的 **Coordinator 项目** 与按本地目录 / SSH 主机分组的 **目录与主机** 清晰分离）以及无项目的 **最近对话**，底部固定账户与齿轮设置。右侧主画布采用径向点阵背景与双层悬浮输入卡，支持直接切换本机目录或 SSH 主机、配置方案、权限模式与模型。

![起始页（浅色悬浮风格）](images/web-workbench-start-light.png#gh-light-mode-only)
![起始页（深色悬浮风格）](images/web-workbench-start-dark.png#gh-dark-mode-only)

**第 1.5 步：全画布「自定义」与「定时任务」工作区。** 点击左侧 **自定义**（`#customize/<tab>`），主画布切为左右两栏——左栏集中列出 `插件 / MCP / Skills / Hooks / Mods / Channels / 记忆` 7 大分类，右栏宽敞展示对应管理面板（无需在居中窄弹窗里操作）：

![全画布自定义 7 分栏工作区](images/web-workbench-customize-dark.png)

点击左侧 **定时任务**（`#schedule`），主画布展示所有工作区与项目 `.claude/scheduled_tasks.json` 中的周期与单次定时任务，支持按目录/项目筛选、可视化创建与编辑（附常用 Cron 预设）、删除确认以及一键 **立即运行**：

![全画布定时任务工作台](images/web-workbench-schedule-dark.png)

**第 2 步：确认命令。** 发出“检查 retrieval.py，把 TOP_K 改成 20，再跑一下测试”后，Claude 读文件、改文件，要跑测试时从输入框上方弹出确认框，写明命令和目录。按 `1` 允许这一次，`2` 本会话内都允许，`3` 拒绝并告诉它怎么做。

![确认命令](images/web-tour-approval.png)

**第 3 步：看结果与悬浮三栏对话。** 活跃会话中三块悬浮圆角画布并列排布（左栏导航、中间对话与渐隐底部输入坞、右侧实时检查器）。每次工具调用是一张卡片：Read 显示路径，Edit 直接显示 diff 和增删行数，Bash 显示命令和确认结果；提及的代码文件带可点击的文件胶囊与定位按钮。回复按 Markdown 渲染，下面一排是 复制 / 重试 / 从这里分支 / 回退。

![活跃对话悬浮三栏（浅色）](images/web-workbench-chat-light.png#gh-light-mode-only)
![活跃对话悬浮三栏（深色）](images/web-workbench-chat-dark.png#gh-dark-mode-only)

**第 4 步：回退。** 用户消息左上角的“↶ 回退”打开确认条：只回退对话，或者连文件改动一起还原。之后的回合从对话里移除，原消息放回输入框，可以改了再发。

![回退](images/web-tour-rewind.png)

**第 5 步：Status 页签与可视化上下文分析。** 右侧 Status 顶部是状态、模型、权限模式和上下文；上下文进度条下方常驻“可视化分析占用”按钮（用到 60% 时与“立即 /compact”并排显示，顶栏上下文气泡里也一样）。下面的分段可以折叠，图里展开了“会话”（完整 ID 和 `uds:` 消息地址，都能一键复制）和“环境”（版本、账号、同目录里正在运行的其他会话、API Base URL、MCP、记忆、沙箱、Hooks）。点击“可视化分析占用”或直接输入 `/context` 会切到右侧“上下文”页签，再点右上角 `⤢` 可展开双栏宽屏仪表盘，查看 Token 环形构成、缓存命中分项、逐轮演进柱状图、工具 Token 占用排行以及可搜索过滤的上下文浏览器逐项下钻。

![Status 页签](images/web-tour-status-env.png)

![双栏宽屏上下文分析仪表盘（浅色）](images/web-ui-context-dashboard-light.png#gh-light-mode-only)
![双栏宽屏上下文分析仪表盘（深色）](images/web-ui-context-dashboard-dark.png#gh-dark-mode-only)

**第 6 步：后台 agent。** 让 Claude 派一个后台 agent 整理 TODO 注释。对话里出现 Agent 卡片和“已交回报告”一行；右侧 Agents 页签点开这个 agent 看它的完整过程，底部输入框直接给它发消息，发出的消息立即显示成气泡，已结束的 agent 带着上下文恢复后回复。

![Agents 页签](images/web-tour-agents.png)

**第 7 步：`@` 菜单。** 在输入框任意位置打 `@`，最上面是可以直接发消息的任务和 agent，下面是工作区（或远端 SSH）文件（用 ChatGPT 账号登录时还有 Codex 应用）。选 agent 后这条消息直接发给它，不经过主会话；在 Coordinator 模式下，任务对话框中 `@协调者` 作为普通文本提及，不会错误地把消息自动转发给协调者。

![@ 菜单](images/web-tour-at.png)

**第 8 步：回合中途插话。** Claude 还在写发布说明时，又发了一句“顺便列出改动过的文件”。这条消息标为“排队中”，模型会在下一个工具间隙读到；等不及就点“立刻发送”或按 `Ctrl+Enter`，当前回合被打断，马上处理这条。按 `Esc` 停止回合时，排队的消息会放回输入框。

![排队中的消息](images/web-tour-queued.png)

**第 9 步：终端抽屉。** Claude 用 Terminal 工具开了两个终端（一个 Python，一个构建日志）后，右侧出现 Tmux 页签；也可点右侧 `+` 直接打开面向用户临时操作的交互式 PTY 终端（支持 SSH 会话直连远端 shell）。

![终端抽屉](images/web-tour-terminals.png)

**第 10 步：Workflow。** 让 Claude 用 workflow 分两个阶段跑基准、写报告。Workflow 页签上方是所选 agent 的输出，下方每个阶段一个抽屉，列出这个阶段的 agent 卡片。

![Workflow 页签](images/web-tour-workflow.png)

点“展开”打开大弹窗：阶段排成看板列，点一张卡片在下方看它的输出。

![Workflow 看板](images/web-tour-workflow-board.png)

**第 11 步：在文件上评论。** 消息里引用的文件点开在中间预览，顶部 `‹` `›` 在对话里的文件之间切换。在图片上点一下放下编号标记，写评论后 `Enter`，评论作为一条消息发给 Claude，写明文件和标记位置。PDF、转换后的 Office 文件同样可以放标记；文本和代码可以选中几行评论，表格可以评论单元格。

![图片评论](images/web-tour-pin.png)

长文件先显示开头，末尾的“显示全部”原地加载整个文件。

![显示全部](images/web-tour-showall.png)

**第 12 步：建项目并分派任务。** 左侧栏“项目”或“Coordinator 项目”旁点 `+`，填名称、目录和项目说明后进入项目视图。告诉协调者“把三项回归分给 worker”，中间出现三行“↳ 交给 @任务”，右边的任务列表按 等你处理 / 运行中 / 已结束 分组；一个任务已经做完待审阅，一个在等你确认命令，一个还在运行。

![项目视图](images/web-tour-project.png)

点“等你确认”的任务进入它的对话：上面是协调者派的任务说明和 worker 的过程，确认框出现在这个任务的输入框上方；在任务框中可直接粘贴或上传图片发给该 worker。

![任务对话与确认](images/web-tour-project-task.png)

任务列表右上角的看板按钮打开任务看板，按 运行中 / 等你确认 / 待审阅 / 已结束 四列排卡片。

![任务看板](images/web-tour-project-board.png)

**第 13 步：三页签设置、3 作用域 `/config` 与外观切换。** 底部齿轮打开设置弹窗（`常规` / `用量` / `配置 (/config)` 三页签）：**常规** 中可在 `clay`（暖陶土）/ `default` / `mono` 三套配色及浅色 / 深色 / 跟随系统之间切换（三套配色均适配悬浮多画布外底托、圆角阴影与渐隐输入坞）；**配置 (`/config`)** 支持在 `Web / Desktop 全局`、`项目共享`、`项目本地` 三档作用域间切换并按需暂存草稿，底部统一粘性保存栏批量落盘并跨会话实时同步。

![深色外观](images/web-tour-dark.png)

## 操作表

| 想做的事 | 在哪里 |
| --- | --- |
| 管理全部插件 / MCP / Skills / Hooks / Mods / Channels / 记忆 | 左侧主导航 **自定义**（`#customize/<tab>`），或输入框输入 `/mcp` `/skills` `/plugins` `/hooks` `/memory` |
| 切换 3 作用域配置并批量保存 | 底部齿轮 **设置 → 配置 (`/config`)**，或在输入框输入 `/config` |
| 单独配置某会话的插件 / MCP / Channels / Hooks（零重启热重载） | 左侧栏右键会话 → **会话配置**（按键 `C`），4 枚单分区切换标签 |
| 管理或立即运行 Cron 定时任务 | 左侧主导航 **定时任务**（`#schedule`），或输入框输入 `/schedule` |
| 收起 / 展开桌面端左侧栏 | 左上角侧栏收起按钮，或 `Ctrl+K` 自动展开并聚焦搜索 |
| 允许 / 拒绝一条命令 | 输入框上方的确认框，`1`–`3` 或 `↑` `↓` + `Enter`，`Esc` 拒绝 |
| 回合进行中再说一句 | 直接 `Enter`（排队）；`Ctrl+Enter` 或“立刻发送”打断当前回合 |
| 回到某条消息之前 | 用户消息上的“↶ 回退”，或回复下方的“回退” |
| 立即压缩上下文 | Status 顶部的“立即 /compact”（上下文到 60% 时出现），或顶栏“上下文” |
| 可视化查看是谁占用了上下文 | 顶栏“上下文”浮层或 Status 页签里的“可视化分析占用”，或输入框发送 `/context`（点 `⤢` 展开双栏宽屏仪表盘） |
| 复制 session id 或消息地址 | Status → 会话，行尾的复制按钮 |
| 给后台 agent 或任务发消息 | Agents 页签里点开它用底部输入框，或在任意输入框里 `@` 选它 |
| 往终端里输入或查看 `MCP App` / `Mods` 面板 | 右侧 `终端`（PTY）、`Tmux`、`MCP App` 或 `Mods` 同级页签 |
| 看 workflow 全部阶段 | Workflow 页签的“展开” |
| 评论图片、PDF 或代码 | 文件预览里点一下放标记，或选中文字后点“评论” |
| 看任务看板 | 项目视图任务列表右上角的看板按钮 |

## 实际输出

文件评论发给 Claude 的消息是这样的（路径、页码和位置由页面填写）：

```text
Comment on `/tmp/web-tour-8Gq6ZB/projects/search-demo/chart.svg` (pinned at 67% from the left, 55% from the top): 这根柱子比上一根低，数值对吗？
```

新版工作台截图来自重新构建的单文件二进制与 Electron 桌面端在临时目录及脚本化假 Messages API 下的实际运行截图（1360×860，`zh-Hans`，Clay 浅色与深色）；其余历史步骤截图来自 Chromium（Playwright）1440×900 实跑录制，所有模型回复与数字均为预设测试数据。
