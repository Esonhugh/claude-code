# Claude Web（本地网页界面）

<!-- lang: zh-Hans -->

> 英文名：`web-ui` · 领域：界面与交互 · [返回功能索引](README.md)

## 这是什么

`claude web` 在本机起一个网页服务并打开浏览器，提供类 Claude Desktop / Codex Desktop 风格的**悬浮多画布工作台**体验：左侧是可折叠的悬浮导航栏（`新对话`、`定时任务`、`自定义`、整体可折叠且直接按本地目录/SSH 主机位置分组并通过四方块/对话框图标区分 Coordinator 专项与普通对话的 `项目` 区、无项目的 `最近对话` 以及底部账号与设置）；中间是主画布（带径向点阵与双层悬浮输入卡的起始页、对话流与底部渐隐悬浮输入坞，或全画布的 `定时任务` / `自定义` 7 分栏工作区）；活跃对话时右侧展开可编辑、可左右滑动的详情标签栏（`Status`、`上下文` 可视化仪表盘、`会话文件`、`工作区文件`、`Agent`、交互式 PTY `终端`、`Tmux`、`内置浏览器`、`监视器`、工作流、`MCP App` 与 `Mods` 同级页签；项目或协调者模式下首标签固定为不可关闭的 `Worker`）；设置弹窗收敛为三页签（`常规` / `用量` / `配置 (/config)`），支持 3 作用域隔离（`Web 全局`、`项目共享`、`项目本地`，不碰 CLI `~/.claude/`）、本地草稿暂存与粘性保存栏批量落盘（`保存更改 (N)` / `放弃更改`）、多会话双向实时同步，以及保存即进程内热重载（修改 `/config`、API Key / Provider、会话配置或协调者项目均在运行中的本地子进程内立即生效，无需重启中断会话）。页面背后跑的还是本机的 claude：每个会话是一个 `claude -p` 子进程，工具、权限、MCP、skills、插件、hooks 和终端里一样，凭据只留在本机，浏览器拿不到。

和终端相比，网页适合这些事：

- 读长回复与富文本跳转：Markdown 表格、代码高亮、LaTeX 公式、Mermaid 图按网页渲染，Edit / Write 直接显示 diff；GitHub Issue / PR / Commit 链接渲染为带图标徽章，提及的工作区文件支持一键预览或在 `工作区文件` 树中定位高亮。
- 看文件与多媒体：上传或引用 PDF、Word、Excel、CSV、Markdown、HTML、图片、音视频（支持 HTTP `206` Range 拖动定位与分块无 `Content-Length` 上传），点一下在中间预览。
- 管全量扩展与定时任务：无需在窄弹窗里翻找，左侧直达全画布 **定时任务（`#schedule`）** 控制台（常驻服务端 Cron 守护自动触发）与 **自定义（`#customize/<tab>`）** 7 分栏工作区（Plugins / MCP / Skills / Hooks / Mods / Channels / 记忆，含缺失 `CLAUDE.md` 一键创建）。
- 看后台与远端：subagent（`Agent`）、workflow、team 成员、交互式 PTY 终端 / `Tmux`、多标签内置浏览器、`MCP App` / `Mods` 同级页签、`监视器`和后台 shell 都在右侧标签栏里；起始页支持直接选择 `~/.ssh/config` 主机在远端执行。
- 管多个会话与项目：支持置顶、按本地目录 / SSH 主机自动分组、悬停看详情、右键重命名 / 分支（`/branch`）/ 退出运行中的进程（`Exit`）/ 封存 / 删除，以及将工作交给 Coordinator 项目拆派多个 worker 并行做，见 [Claude Web 项目](web-projects.md)。

想先看一遍实际界面，见按操作顺序截图的 [Claude Web 界面导览](web-ui-tour.md)。想在独立窗口里用、不占本机端口，见 [桌面应用](desktop-app.md)。

<details lang="en"><summary>English</summary>

> Name: `web-ui` · Area: UI and interaction · [Back to index](README.md)

## What it is

`claude web` starts a local web server and opens a **floating multi-sheet workbench** inspired by Claude Desktop and Codex Desktop: a collapsible left rail (`New Conversation`, full-canvas `Schedule` console backed by a server-side Cron daemon, 7-tab `Customization` workspace, a collapsible `Projects` section grouping directly by Local folder or SSH host and distinguishing Coordinator projects from normal chats via four-square vs chat icons, `Recent Conversation` for project-less threads, plus Account and Settings); a floating center canvas (radial dot-matrix StartPage with two-tier composer card, warm conversational feed with sticky gradient dock, or full-canvas workbench views); and an editable, horizontally scrollable right-panel tab bar during active sessions (`Status`, visual `Context` inspector & wide dashboard, `Files`, `Workspace`, untranslated `Agent`, interactive PTY `Terminal`, untranslated `Tmux`, multi-tab `Browser`, `Monitor`, `Workflow`, `Background Tasks`, peer `MCP App` & `Mods` tabs, and Mod panes—with a pinned non-closable `Worker` tab first in Project/Coordinator mode). Settings is converged into **3 tabs** (`General` / `Usage` / `Config (/config)`) with 3-scope isolation (`Web global`, `Project shared`, `Project local`, leaving CLI `~/.claude/` untouched), local draft staging with a unified sticky save bar (`Save changes (N)` / `Discard`), multi-session bidirectional live sync, and zero-restart in-process hot reload on save (updating `/config`, API keys/providers, session configs, or project coordinators takes effect immediately inside running local sessions without restarting child processes). Behind the page it is still your local claude: each session is a `claude -p` child process with the same tools, permissions, MCP servers, skills, plugins and hooks as in the terminal, and credentials stay on your machine where the browser cannot reach them.

Compared with the terminal, the web UI is better for:

- Reading long replies & rich links: Markdown tables, highlighted code, LaTeX math, Mermaid diagrams, inline Edit/Write diffs, GitHub PR/Issue/Commit badges, and clickable file pills that preview or reveal directly inside the `Workspace` tree.
- Reviewing files & media: upload or reference PDF, Word, Excel, CSV, Markdown, HTML, images, and seekable audio/video (`206 Partial Content` streaming, plus chunked/no-`Content-Length` uploads for workers and pastes).
- Managing schedules & customization in full canvas: dedicated `#schedule` cron console (over `.claude/scheduled_tasks.json`, with server-side daemon, presets and Run Now) and `#customize/<tab>` split workspace (`Plugins / MCP / Skills / Hooks / Mods / Channels / Memory`, including one-click `CLAUDE.md` creation).
- Watching background & remote SSH work: subagents (`Agent`), workflows, team members, interactive PTY `Terminal` (including SSH sessions), `Tmux`, multi-tab built-in `Browser`, peer `MCP App` & `Mods` tabs, `Monitor`, and StartPage `~/.ssh/config` host selection.
- Managing many sessions & projects: pin, group automatically by Local folder or SSH host, hover for details, right-click to rename, branch (`/branch`), exit (`Exit`), archive or delete, or delegate parallel work through Coordinator projects ([Claude Web projects](web-projects.md)).

To see the real UI first, read the step-by-step [Claude Web tour](web-ui-tour.md). For a separate window that listens on no port, see the [desktop app](desktop-app.md).

</details>
<details lang="zh-Hant"><summary>繁體中文</summary>

> 英文名：`web-ui` · 領域：介面與互動 · [返回功能索引](README.md)

## 這是什麼

`claude web` 在本機啟動網頁服務並開啟瀏覽器，提供類 Claude Desktop / Codex Desktop 風格的**懸浮多畫布工作台**體驗：左側為可摺疊的懸浮導覽列（`新對話`、`定時任務`、`自訂`、整體可摺疊並直接依本機目錄/SSH 主機位置分組、以四方塊/對話框圖示區分 Coordinator 專項與一般對話的 `專案` 區、無專案的 `最近對話`，以及底部帳號與設定）；中間為主畫布（帶徑向點陣與雙層懸浮輸入卡的起始頁、對話流與底部漸隱懸浮輸入塢，或全畫布的 `定時任務` / `自訂` 7 分欄工作區）；活躍對話時右側展開可編輯、可左右滑動的詳情標籤列（`狀態`、`上下文` 視覺化儀表板、`工作階段檔案`、`工作區檔案`、`Agent`、互動式 PTY `終端機`、`Tmux`、多標籤內建瀏覽器、`監視器`、工作流程、`MCP App` 與 `Mods` 同級頁籤；專案或協調者模式下首標籤固定為不可關閉的 `Worker`）；設定彈窗收斂為三頁籤（`一般` / `用量` / `設定 (/config)`），支援 3 作用域隔離（`Web 全域`、`專案共享`、`專案本機`，不碰 CLI `~/.claude/`）、本地草稿暫存與粘性儲存列批次落盤（`儲存變更 (N)` / `放棄變更`）、多會話雙向即時同步，以及儲存即行程內熱重載（修改 `/config`、API Key / Provider、會話配置或協調者專案均在執行中的本機子行程內立即生效，無需重啟中斷工作階段）。頁面背後跑的仍是本機的 claude，憑據只留在本機。

和終端相比，網頁適合這些事：

- 讀長回覆與富文本跳轉：Markdown 表格、程式碼高亮、LaTeX 公式、Mermaid 圖、Edit / Write diff、GitHub PR / Issue 徽章以及工作區檔案一鍵預覽與定位。
- 看檔案與多媒體：支援 PDF、Office、HTML、圖片與可拖動進度的影音串流（HTTP `206` Range 與分塊上傳）。
- 全畫布管理擴充與排程：左側直達 `#schedule` 定時任務工作台與 `#customize/<tab>` 7 分欄自訂工作區。
- 看後台與遠端 SSH：subagent（`Agent`）、workflow、互動式 PTY 終端機（含 SSH）、`Tmux`、多標籤內建瀏覽器與起始頁 SSH 主機選擇。
- 管理多個會話與專案：置頂、依本機目錄 / SSH 主機分組、右鍵選單（重新命名 / 分支 / 退出 / 封存 / 刪除），以及透過 Coordinator 專案派工給多個 worker，見 [Claude Web 專案](web-projects.md)。

想先看一遍實際介面，見按操作順序截圖的 [Claude Web 介面導覽](web-ui-tour.md)。想在獨立視窗裡用、不佔本機埠，見 [桌面應用](desktop-app.md)。

</details>

## 什么时候用

- 回复里有表格、公式、图，或者要对照着看文档、预览音视频与网页。
- 想在统一工作台里同时管理多个本地 / SSH 会话、Coordinator 项目、定时任务以及 MCP / Skills / Plugins / Hooks / Mods / Channels。
- 在同一个局域网里的另一台设备（比如平板、手机）上看进度、批准工具调用（需要显式打开局域网访问，见“安全模型”）。

## 快速上手

**第 1 步：启动。**

```text
$ claude web
Claude web UI: http://127.0.0.1:33777/?token=…
Sessions start in ~/.claude/web/workspace and run with your local credentials and full access to this machine. Press Ctrl+C to stop.
```

浏览器会自动打开这个地址（SSH 会话里或加 `--no-open` 时只打印）。地址里的 token 用一次就换成 cookie，地址栏随即去掉 token。已经有一个 `claude web` 在跑时不会再起第二个，而是打印 `claude web is already running (pid …) at …` 并打开它。默认标签页图标是侧边栏的像素蟹，系统为深色时图标底色变深；也可[自定义品牌图标](#自定义品牌图标)。

**第 2 步：开始对话。** 起始页位于悬浮主画布内，背景带有径向渐隐点阵纹理，居中是双层悬浮输入卡（`.wl-composer-card`）：上方为输入区与 `+` 附件菜单，下方嵌入式底栏左侧可切换运行环境（`此电脑` / `~/.ssh/config` 与 `sshConfigs` 中的 `SSH 主机`）与工作目录（默认 `~/.claude/web/workspace`，也支持临时对话、最近目录或手动路径），右侧为配置方案、权限模式（紧凑短标签 + 完整悬停提示）与模型 / 思考强度选择器。还没有会话时，在光标任意位置输入 `/` 可触发命令和 skill 补全（输入空格或无匹配即自动收起），在任意位置输入 `@` 可搜索工作区或远端 SSH 目录里的文件。第一条消息发出时才启动会话进程；首次在默认目录外启动会话时，页面会先提示目录信任确认。

![起始页（浅色 Clay 悬浮风格）](images/web-workbench-start-light.png#gh-light-mode-only)
![起始页（深色 Clay 悬浮风格）](images/web-workbench-start-dark.png#gh-dark-mode-only)

**第 3 步：确认工具调用。** 需要你确认的工具调用从输入框上方弹出，写明 Claude 想运行什么命令、在哪个目录。按 `1`–`3` 直接选，或者 `↑` `↓` 加 `Enter`；`Esc` 拒绝。选“拒绝，并告诉 Claude 怎么做”后光标回到输入框，下一句话就是给它的说明。确认结果会留在对话里（例如“已允许一次”）。当 Claude 通过 `AskUserQuestion` 提问时，输入框上方会直接展示单行紧凑选项、`Dismiss`（拒绝并把焦点交还输入框）与 `下一个`/`提交` 按钮、可横向滚动的多题标签页、选项预览与备注，以及内联自适应高度的多行“其他”自定义输入框（`Shift+Enter` 换行、`Enter` 确认或步进）；长题目、多行内容、长选项说明与无空格长链接会自动折行并在问题卡片内纵向滚动，回答后会把选择结果记在工具卡片上。

![审批](images/web-tour-approval.png)

**第 4 步：看过程和结果。** 每次工具调用是一张卡片：Read、Bash 显示路径或命令，Edit / Write 显示 diff 和增删行数，点文件路径在中间预览或点定位图标在右侧 `工作区文件` 树中展开高亮。对话里提及的 GitHub PR / Issue / Commit / Release / Actions 链接会自动渲染为带状态图标的徽章；普通超链接可一键在右侧多标签内置浏览器中打开。MCP 工具如果带 `ui://` 界面（MCP Apps），卡片下方直接显示这个页面，见 [MCP Apps](mcp.md#mcp-apps工具自带界面)；切换浅色 / 深色时页面会通知它（`ui/notifications/host-context-changed`，带 `theme`）。回复按 Markdown 增量渲染，代码块带复制按钮；Mermaid 图按页面当前的浅色 / 深色画，切换外观时重画。顶栏是运行状态、工作目录（或 `SSH · <主机>:<目录>` 徽标）、上下文占用（点开看明细，可以立即 `/compact`）和“导出”。底部输入框悬浮在渐隐遮罩之上，右侧 Status 页签汇总这个会话的模型、权限模式、上下文、用量、目标与待办和后台任务数。

![对话、悬浮三栏与代码回复（浅色）](images/web-workbench-chat-light.png#gh-light-mode-only)
![对话、悬浮三栏与代码回复（深色）](images/web-workbench-chat-dark.png#gh-dark-mode-only)

**第 5 步：预览文件与音视频。** 点“+”上传文件、添加图片，或者直接拖进页面、粘贴截图（单个文件不超过 50 MB，每个会话共 500 MB，0 字节的空文件也能上传；兼容无 `Content-Length` 的分块传输及 Worker 面板粘贴未命名图片自动补齐扩展名；5 MB 以内的图片直接作为图片发给模型）。在任意位置输入 `@` 按路径搜索工作区（或远端 SSH）文件并插入引用。消息里的文件徽章、工具卡片里的路径都能点开预览：

| 类型 | 预览方式 |
| --- | --- |
| 文本、代码、Markdown | 高亮的代码或渲染后的 Markdown（支持行号跳转高亮）；大文件先显示开头 1 MB / 2000 行，末尾的“显示全部”原地加载整个文件 |
| CSV、XLSX | 表格，XLSX 可以切工作表；先显示前 500 行，“显示全部”加载其余行 |
| DOCX | 正文 |
| PDF | 所有页连续上下滚动 |
| HTML、SVG | HTML 在无权限的 sandbox iframe 里显示，可切桌面 / 平板 / 手机宽度；SVG 清理后按图片显示；脚本都不执行 |
| 图片 | 支持 1:1 原尺寸、滚轮缩放、左键拖拽平移与角标尺寸调节 |
| 视频、音频 | 原生流式播放与 HTTP `206 Partial Content` Range 拖动定位（含桌面端 Electron sidecar 分块流透传） |
| PPTX | 本机装了 LibreOffice（`soffice`）时转成 PDF 再预览；没有时在浏览器里直接画出每一页幻灯片（不加载外部媒体，只保留 http、https、mailto 链接） |
| PPT、DOC、RTF、ODT、XLS、ODS | 本机装了 LibreOffice（`soffice`）时转成 PDF 再预览，否则提示下载 |

预览栏顶部的 `‹` `›` 在这段对话里出现过的文件之间切换，也可以定位到工作区树、在新标签页打开或下载，`Esc` 关闭。

**评论文件。** 在图片、SVG、PDF、转换后的 Office 文件或浏览器画出的幻灯片上点一下，放下一个编号标记并写评论，`Enter` 发送；评论作为一条消息发给 Claude，写明文件、页码和标记位置（“pinned at 67% from the left, 55% from the top”）。文本和代码里选中几行后点“评论”，消息写明行号；渲染后的 Markdown、Word、PDF 和幻灯片引用选中的文字（PDF 与幻灯片同时写明页码）；表格可以评论单个单元格；HTML 预览多一个“源码”视图，同样能按行评论。对话里的图片右键或双击放大后也能放标记。

![文件预览](images/web-ui-preview.png)

**第 6 步：命令和 skill。** 输入框里任意位置打 `/` 弹出命令和 skill 列表（不要求必须在行首），按名字过滤，`↑` `↓` 选择、`Enter` 或 `Tab` 补全；输入空格、无匹配或按 `Esc` 立即关闭并保留自由文本。列表来自会话自己报告的命令，只包含 `-p` 模式下能跑的；只对终端有意义的命令不列出。支持 `/branch`（创建当前对话的新分支并打开）、`/fork`（将当前对话复制到新的后台会话中运行），以及 `/schedule`、`/mcp`、`/skills`、`/plugins`、`/hooks`、`/memory` 直接跳转到全画布工作台视图。打开 **自定义 → Skills** 时，来源分组（用户 / 内置 / 插件）可像目录一样折叠或展开，技能名直接展示名称而不带前导 `/`（例如直接显示 `ego-browser`）。

![命令面板](images/web-ui-palette.png)

**第 7 步：看后台 `Agent`。** 右侧 `Agent` 页签（各语言界面下均固定显示为 `Agent`）列出主会话和它派出的 subagent、workflow、team 成员，按运行中 / 已结束分组，每行有类型、描述、耗时和 tokens，运行中的可以停止。点一行看它的完整过程；底部输入框直接给它发消息：运行中的 subagent 在下一个工具间隙收到，已结束的带着原有上下文在后台恢复，运行中的 team 成员直接收到。对话里的 Agent 卡片也能点过来。

![Agent 页签](images/web-ui-agents.png)

![和 agent 对话](images/web-tour-agents.png)

**第 8 步：账号和认证。** 左下角是账号卡片（订阅账号显示名字和套餐，API key 显示“API User”）。点开依次是 认证 ›、设置、统计、快捷键、退出登录。“认证”子菜单在 Anthropic OAuth（Claude 账号）、OpenAI OAuth（ChatGPT 账号）、Anthropic API key、OpenAI API key、Google Gemini API key（`CLAUDE_CODE_USE_GEMINI=1`）之间切换，打勾的是当前使用的；API key 行点“编辑”打开对话框，填 key 和可选的 Base URL（只接受 http / https），按“保存并使用”。页面上只显示末 4 位和主机名，右侧 `Status → 环境` 面板区分 Web/桌面端 UI 保存的密钥与 CLI `/login`。修改 API Key / Base URL / OAuth 或登出时，服务端通过进程内 `reload_auth`（配合 `syncHostAuthEnv` 回滚旧环境变量）将新凭据实时热重载到所有运行中的本地会话与协调者进程中立即生效，不重启子进程也不中断当前对话（跨 Provider 切换时自动重置旧 Provider 专属的 `model` / `effort` / `context_window` 并同步清理 `session_settings`；远端 SSH 会话不推送本地环境变量）。是否已登录和 `claude auth status` 的判断一致（宿主管理的 token、`ANTHROPIC_AUTH_TOKEN`、apiKeyHelper、Bedrock、Vertex、Foundry 都算）。没有登录时对话区显示登录卡片：点按钮在新标签页登录，打不开时复制链接登录，再把授权码粘贴回来。

![账号与认证](images/web-ui-account.png)

**第 9 步：设置和统计。** “设置”已收敛为**三个页签**：

- **常规**：界面语言、界面名称、外观、配色、动效、工作目录、访问地址、局域网访问状态。界面语言、外观、配色和动效只存在这个浏览器里；`界面名称` 与 `/config` 统一采用**本地草稿暂存 + 手动保存**（不再输入 400ms 自动落盘）。外观在这个浏览器里没选过时沿用 CLI 的 `/theme`：`light` 开头的主题为浅色，`dark` 开头的为深色，`auto` 和自定义主题跟随系统；CLI 没改过主题时是默认的 `dark`，页面也显示深色，想跟随系统就在这里选“跟随系统”，或在终端 `/theme` 选 auto。配色默认 Clay。动效默认“跟随系统”，选“减少”后运行中的圆点、转圈和加载闪光停下来，和系统打开“减少动态效果”时一样。页面在 React 启动前就按保存的外观、配色和动效上色，刷新时不再先闪一下 Clay 浅色。
- **用量**：本会话和订阅额度。
- **配置（`/config`）**：与 TUI `/config` 等价的交互式配置中心（也可直接在起始页或对话输入框输入裸 `/config` 唤起）。遗留的独立“功能开关”（`WebSettings.features`）已彻底移除（`/api/settings` 仅接受 `uiName` 与 `daybreak`，传入 `features` 返回 HTTP `400`），常用开关统一收敛至此页签顶部由 `/config` 单一真相源管理（自动压缩、后台代理进度摘要、记忆自动提取〔无头/Web 显式开启后放行后台提取，停机提供 `35s` 提取宽限〕、包含 Git 工作流指令、输入建议；`promptSuggestionEnabled` 按会话经 `get_settings` 隔离生效，不再跨会话暂停）。提供 **3 档作用域切换**且绝不读写 CLI 共享的 `~/.claude/`：**`Web 全局` / `Desktop 全局`**（`~/.claude/<web|desktop>/settings.json` + `.claude.json`）、**`项目共享`**（`<目录>/.claude/settings.json`）、**`项目本地`**（`<目录>/.claude/settings.local.json`）；无显式项目/工作区或处于 SSH 会话时自动禁用项目/本地作用域；每行显示当前生效来源徽章（`托管策略` / `生效：项目本地` / `生效：项目共享` / `生效：Web|Desktop 全局` / `默认`），并支持 **`撤销`** 与 **`恢复继承`**（`unset`）。所有控件（开关、枚举下拉、语言预设/自定义输入、文本/数字/插件 `string[]` 数组）均仅暂存本地草稿，保存前零写入请求；点击弹窗底部粘性保存栏 **`保存更改 (N)`**（或 **`放弃更改`**）才批量落盘并广播同步。同时保留实时搜索、5 个分类筛选（`全部` / `模型与记忆` / `工作流与权限` / `界面与 CLI` / `Mods 与插件`）、`当前实时会话` / `工作区默认配置` 连接徽标、可读本地化枚举下拉（`light-*`/`dark-*` 主题变体与 `prefersReducedMotion` 经 `/api/info` 同步前端外观与动效）、引擎内置项全量译文（插件项保留 manifest 原文）、策略锁定/只读徽标（`model` 与 `teammateDefaultModel` 只读并引导至 `/model`；移除无用 `autoUpdatesChannel`；插件 `sensitive` 字段标记为“敏感项 / 请在插件页配置”）。**双向实时同步**：点击保存或在聊天框执行 `/config key=value` 后，服务端（`GET/PUT /api/ext/config`、`list_config`/`set_config`/`sync_config` 支持 `scope`/`unset`/`entries` 与 `system/config_changed` 广播）会刷新缓存并推送到所有运行中的本地会话与已打开的设置弹窗；`#customize` 切换技能或保存 Mod 源码也会同步广播 `reload_skills` / `reload_plugins` 原地热重载。

“统计”按 7 天 / 30 天 / 全部汇总最常用模型、输出 tokens、会话数、连续使用天数，下面是按模型的每日 tokens 曲线和活跃热力图（悬停看当天数字）。

![设置](images/web-ui-settings.png)

![统计](images/web-ui-stats.png)

## 自定义品牌图标

- 浏览器：放置 `~/.claude/web/icon.png`，重启 `claude web` 后重新打开或刷新页面。登录后，左上角品牌图标和浏览器标签页共用这张图。
- 桌面：放置 `~/.claude/desktop/icon.png`，退出并重启应用。只替换窗口内容内的品牌图标，不影响 Dock、开始菜单或安装包。
- 设置了 `CLAUDE_CONFIG_DIR` 时，以它代替 `~/.claude`。仅支持固定文件名 `icon.png`，文件不超过 1 MiB、宽和高各不超过 1024 像素，不接受链接。图片等比缩小到最长边最多 128 像素；非正方形透明补边，不裁切、不拉伸，也不在服务端放大小图。删除图标或文件无效时，重启后恢复默认图标。

## 左侧栏

左侧采用沉降式桌面导航轨，与右侧圆角悬浮主画布形成清晰层次。顶部是品牌区与两枚图标按钮：**搜索切换**（`Ctrl+K`）与**桌面端折叠/展开侧栏**。往下分为四个功能区：

1. **顶部主操作轨**：`+ 新对话`（`New Conversation`）、`定时任务`（`Schedule`）、`自定义`（`Customization`）。后两项直接把右侧悬浮主画布切换为全画布工作区，不再挤在旧版小弹窗里。
2. **置顶（Pinned）**：右键置顶的重要会话固定在顶部，刷新后保持。
3. **项目（Projects，可整体折叠）**：直接按目标工作区位置分组并显示位置图标——本地目录显示文件夹图标（展开或当前选中时切换为打开文件夹，组内存在活跃运行对话或运行中专项时高亮为**绿色打开文件夹**）、SSH 远端显示主机图标；点击任意本地文件夹右侧的 `+` 可弹出快捷菜单，一键**新建对话（`N`）**或在该目录下**新建专项（Coordinator，`C`，自动预填目录路径）**。同一位置下以行首图标区分对话类型——**协调者专项与协调者模式会话**使用专属**四方块图标**（右侧默认固定 `Worker` 面板），**普通对话**使用极简**对话框图标**。
4. **最近对话（Recent Conversation）**：归置不属于任何目录或项目的临时会话。
5. **最底部**：用户信息卡片与 `⚙` 设置快捷入口，点开进入认证切换、设置、统计、快捷键与退出登录。

每条会话行与专项行保持统一视觉规范：行首始终保留类型图标（Coordinator 专项与协调者会话为四方块图标，普通对话为对话框图标），标题后方的行尾统一用**绿色圆点**标记正在运行/已激活的后台进程（未读会话加粗并附蓝点）。全站控件在点击和键盘焦点时均使用干净的焦点样式，不出现外围黑框轮廓。

鼠标停在一行上会出现提示卡片：标题、最近修改、目录/主机、状态、改动的文件数、ID（拿不到的字段不显示）。鼠标可以移进卡片，选中里面的文字复制。行右侧的按钮置顶 / 取消置顶。

![悬停卡片](images/web-ui-sidebar.png)

右键一行打开上下文菜单，菜单打开时直接按字母执行（旧版所有右键操作与快捷键全部完整保留）：

![右键菜单](images/web-ui-menu.png)

| 对象 | 菜单项 | 按键 | 作用 |
| --- | --- | --- | --- |
| 会话 | 标为未读 / 已读 | `U` | 未读的会话点开后自动变成已读 |
| 会话 | 置顶此会话 / 取消置顶 | `P` | 移到“置顶”段，刷新后保留 |
| 会话 | 重命名 | `R` | 行内编辑，`Enter` 保存，`Esc` 取消 |
| 会话 | 会话配置 | `C` | 选配置方案、单独开关插件、MCP 服务器、channel 和 hooks，见 [Claude Web 会话配置](web-session-config.md) |
| 会话 | 分支会话 | `B` | 从该会话创建新分支会话并打开 |
| 会话 | 移至项目 › | | 子菜单里选一个项目；会话从目录分组移到项目的任务列表，搜索仍能找到 |
| 运行中会话 | 退出进程（`Exit`） | `E` | 结束当前活跃运行中的会话子进程；未启动或不活跃的会话不展示该项 |
| 会话 | 封存 / 取消封存 | `A` | 封存后从列表移走，搜索仍能找到；在搜索结果里右键已封存的会话，同一位置是“取消封存”，放回列表 |
| 会话 | 删除 | `D` | 菜单里再确认一次；先结束会话，再删除它的 transcript 和上传目录 `~/.claude/web/uploads/<session id>/` |
| 项目 | 重命名 / 项目设置 / 封存 / 删除 | `R` / `S` / `A` / `D` | 见 [Claude Web 项目](web-projects.md) |
| 已封存的项目 | 取消封存 | `A` | 已封存的项目只在搜索时列在“项目”段里，不能打开；点击或右键只有这一项，取消后回到项目列表 |

`Esc` 关闭菜单。输入框和重命名框里右键仍是浏览器自带的菜单。

点一个历史会话先只读显示记录，长会话往上滚时加载更早的消息；在输入框里开始输入才在原目录（或原 SSH 主机）恢复它，之前的上下文照常带上。同一个会话同一时间只能在一个标签页里打开。没有标签页连着的会话空闲 `--idle-timeout` 后结束。

会话选的模型、effort、上下文窗口（模型菜单统一提供 `auto`、`100k`、`128k`、`200k`、`272k`、`320k`、`400k`、`500k`、`1M` 九档；未上报上限的自定义模型同步开放全部数值档位，切换后右侧 `Status`/`ContextPane` 实时刷新分母与触发阈值）和权限模式保存在服务端（`projects.sqlite`），刷新页面、新开标签页或会话进程空闲结束后再恢复，都按原来的选择继续；断线期间改的选择会在重新连上后补发。刷新时如果回合还在跑，页面显示到目前为止的输出并继续接收，回合中排队的消息仍显示为“排队中”，轮到时各显示一次；回合刚结束就刷新，最后一轮也会显示且只显示一次。占着会话的标签页关闭后，被锁住的标签页自动接管。会话进程异常退出时，错误框显示退出码和最后一行 stderr，而不是只写“The session ended.”。会话断开连接（网络中断、服务重启、被别的标签页占用）时，还没回答的确认框立刻撤下，重新连上后服务端再弹出一次，回答后照常执行。网络断开（切换 Wi-Fi、电脑休眠）时页面自动重连还在运行的会话进程，约三分钟内连不上或进程已经结束，就提示断开，发一条消息即可恢复。输入 `/clear`（或 `/reset`、`/new`）会在同一目录开一个新会话，沿用原来的模型、effort 和权限模式；项目协调者里不支持。地址里的会话即使不在侧栏最新 200 条里，刷新后也会重新打开。

## 全画布工作区：自定义（`#customize`）与定时任务（`#schedule`）

### 自定义工作区（`#customize`）

点击左侧栏 **自定义**（或输入 `/plugins`、`/mcp`、`/skills`、`/hooks`、`/memory`）进入分栏式全画布工作区：

- **左分栏导航**：聚合 **Plugins**、**MCP**、**Skills**、**Hooks**、**Mods**、**Channels**、**Memory** 七大配置分类，单屏直达无需反复开关弹窗。
- **右侧管理面板**：
  - **Plugins**：已安装 / 内置 / 发现市场（Esonhugh-Marketplace 默认排第一，`CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL=1` 关闭）以及 ChatGPT 账号下的 Codex Apps；
  - **MCP & Channels**：查看服务器连接状态、重新认证、按会话开启本地开发频道（带本地开发确认提示）；条目超过 4 项时自动显示搜索过滤框；
  - **Skills**：按用户 / 内置 / 插件目录折叠展开，支持全文检索与快速预览；
  - **Hooks & Mods**：只读展示生效的 Hook 规则，管理 JS/TS/Wasm Mod 扩展；
  - **Memory**：搜索并审阅自动记忆与 `CLAUDE.md` 文件；目标 `CLAUDE.md` 尚不存在时提供一键创建按钮（`POST /api/ext/memory`）。

![自定义工作区（深色）](images/web-workbench-customize-dark.png)

### 定时任务工作区（`#schedule`）

点击左侧栏 **定时任务**（或输入 `/schedule`）进入全画布 Cron 管理面板，直接读写各工作目录、项目及持久化非工作区目录中的 `.claude/scheduled_tasks.json`（由 `/api/schedules` 配合按路径锁 `cronTasksLock.ts` 提供完整 CRUD）：

- 支持按目标项目 / 目录筛选，展示下次触发时间、最近执行时间、重复/单次徽标与原始 Cron 表达式；
- **新建 / 编辑**支持常用时间预设（每小时、每天 9:00、工作日 9:00、每周一/五）或任意 5 段 Cron 表达式；
- **常驻服务端 Cron 守护进程（PR #1814）**：`claude web` 与桌面应用运行期间，后台 `cronSchedulers` 自动监控已注册目录并在到期时拉起周期/过期补跑会话（复用 `spawnConfig` 并自动标记未读），服务关闭时统一回收；
- 支持一键 **立即运行**（直接在对应工作目录或项目下发起一次新会话并执行该提示词）与确认删除。详细用法见 [定时任务：Cron、/loop 与 ScheduleWakeup](scheduled-tasks.md#在-web-与桌面端可视化管理schedule)。

![定时任务工作区（深色）](images/web-workbench-schedule-dark.png)

## 右侧面板

右侧采用**单行可左右滑动、可编辑标签栏**：点击标签栏右侧的 `+`（支持搜索面板与功能）按需打开 `会话文件`（Files）、`工作区文件`（Workspace 文件树）、`Agent`（各语言均不翻译）、`终端`（交互式临时操作 Terminal）、`Tmux`、`监视器`（原“监控”）、`Workflow`、`后台任务`、`MCP App`（#1810/#1811）、`内置浏览器（Browser）`、`Mods` 以及各个 Mod 自定义面板标签；每个非固定标签均带关闭按钮 `×`，全部标签关闭时右侧分栏自动收起。以项目模式或协调者模式启动时，右侧首标签默认固定为不可关闭的 `Worker`（中英文均显示为 `Worker`）。

| 页签 | 内容 |
| --- | --- |
| `Worker` | 项目或协调者模式下固定置顶且不可关闭的第一个标签，集中展示 worker 任务列表、状态分组、审批与结果（见 [Claude Web 项目](web-projects.md)） |
| Status | 顶部是状态、模型、思考强度、权限模式和上下文占用，旁边提供“可视化分析占用”按钮（用到 60% 时并排出现“立即 /compact”，与顶栏上下文浮层一致，回合运行中也支持点击排队执行 `/compact`）；下面的分段可以折叠：本会话用量（tokens、缓存、费用）、后台（三列表格，列为 **后台任务类型 / Type**、**运行中数量 / Running**、**全部数量 / Total**，其中 `Agent` 与 `Tmux` 不翻译，去掉待确认行数）、目标与待办、会话（名称、完整 ID 和 `uds:` 消息地址，都带复制按钮；工作目录、轮次）、环境（版本、账号、同一目录里正在运行的其他会话和它们的消息地址、API Base URL、代理、MCP、记忆、沙箱、Hooks）。ChatGPT 账号即使会话没在运行也显示 5 小时和每周额度 |
| 上下文（Context） | 可视化上下文分析面板（输入 `/context`、点击顶栏上下文浮层或 Status 页签中的“可视化分析占用”、或通过 `+` 打开）：展示轮次 / 步数 / 技能加载 / 上下文事件与编队统计、Token 构成环形图与前缀缓存命中分项条、活动占比与逐轮 Token 演进柱状图、带 `45°` 斜纹压缩缓冲区的当前上下文堆叠条与工具 Token 占用排行，以及支持实时搜索过滤的上下文浏览器逐项下钻；右上角 `⤢` 可展开为双栏宽屏仪表盘 |
| 会话文件（Files） | 这个会话读写和上传过的文件，点开预览 |
| 工作区文件（Workspace） | 当前会话目录的文件树（支持在工作区内直接浏览与打开预览） |
| `Agent` | subagent、workflow、team 成员的树（所有语言界面均显示为 `Agent`），见第 7 步 |
| 终端（Terminal） | 基于 WebSocket PTY 的交互式 xterm 终端，支持直接在终端画面内键入、移动光标和触发终端快捷键临时执行命令，带“清屏”“重启”操作 |
| `Tmux` | Agent 通过 Terminal 工具打开的 `Tmux` 会话（所有语言均显示为 `Tmux`），以交互式画布直接显示与输入操作，行内可发送 Ctrl+C 或停止 |
| Workflow | 上方是所选 agent 的输出，下方每个阶段一个抽屉，列出这个阶段的 agent 卡片；结构化输出在弹窗里看；“展开”打开大弹窗，阶段排成看板列，点卡片在下方看它的输出；“停止 workflow”是红色按钮 |
| 监视器（Monitor） | Monitor 任务和最近的事件 |
| 后台任务 | 后台 shell、终端、监视器等任务的命令、状态、时长和最后一行输出，可以停止 |
| `MCP App` | 独立同级页签（#1810/#1811），集中浏览与切换本会话检测到的 SEP-1865 MCP Apps（`ui://` 沙箱页面） |
| 内置浏览器（Browser） | 在工作台内以多标签页方式预览受支持的 HTTP(S) 超链接与本地开发服务；桌面端自动联动 Electron `BrowserView` 与弹窗遮挡控制 |
| Mod 面板 | 启用的 [Mod](mods.md) 用 `$.ui.open` 打开的每个面板各占一个可编辑页签，支持通过 `+` 选择器按需加入与关闭，也支持 `backgroundColor`、`placement: 'widget'` 与自带边框根盒子的标题去重；面板关闭后页签消失。面板上的“Open on canvas”把它作为一个页签放进中间栏（和文件预览并列，切换页签时 Mod 保留自己的状态） |
| Mods | 统一同级页签（#1810/#1811），集中列出各 Mod 的状态条目与自定义面板入口 |

Mod 画在终端里的东西在网页和桌面端也有对应位置：`AbovePrompt` 状态条（无外框直接紧贴在输入框上方并与输入栏同宽）、输入框上方的 toast、`PromptHint`、`Backdrop`（随主题注入毛玻璃与颜色变量，透明背景穿透展示）及 `<Svg>` 图形渲染、对话里被 `ui.render` hook 改写的消息行、输入框的改写 / 补全 / 装饰，以及 Mod 自己的斜杠命令。Mod 文本节点保留多空格缩进对齐（`white-space: pre-wrap`），内置 xterm 与终端视图收紧 `line-height: 1.2` 以消除盒线字符之间的横向条纹缝隙；Mod 用的终端颜色（red、gray 等）跟随当前配色和浅色 / 深色。Mod 的 Client 代码在独立来源的沙箱 iframe + Worker 里运行，不能联网，不能 `eval`，卡住 2 秒就被停止。

窗口窄于 1100px 时左侧栏收起成抽屉；760px 以下右侧面板也变成抽屉，从顶栏的按钮打开。

![手机宽度](images/web-ui-phone.png)

### 可视化上下文分析面板（`/context`）

在 `claude web` 与桌面应用中，无需在对话流里阅读纯文本表格，有四种方式随时打开可视化上下文分析：

1. 在顶栏点击上下文占用气泡（如 `58% 上下文`），浮层底部在“立即 /compact”旁直接点击 **可视化分析占用**；
2. 在右侧 **Status** 页签的上下文进度条下方点击 **可视化分析占用**（占用达到 60% 时与“立即 /compact”并排显示）；
3. 在输入框直接发送 `/context`（普通会话与项目协调者会话均原生拦截并切到右侧 **上下文** 页签）；
4. 点击右侧标签栏 `+` 选择 **上下文**。

![顶栏浮层与右侧 Status 页签中的“可视化分析占用”入口](images/web-ui-context-buttons.png)

右侧 **上下文** 页签默认以单列紧凑卡片排布，点击右上角 `⤢` 可展开为 **1120px 双栏宽屏仪表盘**，完整展示五大分析视图：

- **上下文统计总览**：汇总轮次、步数、已加载 / 全部技能数、模型回复数与上下文事件（注入 / 压缩 / 按需延迟），下方细分输入输出与执行动作（用户 / 读取 / 写入 / 命令 / MCP·网络）、工具调用频次标签以及当前主 Agent 与子 Agent 编队状态。
- **Token 统计与缓存命中**：内联 SVG 圆环图按六类固定无障碍色槽展示系统提示词、记忆与指令文件、内置工具定义、MCP 工具与指令、技能与自定义代理、对话消息明细的占比，并附带缓存读取 / 缓存写入 / 未缓存输入 / 模型输出分段比例条。
- **活动统计与逐轮轨迹**：统计模型思考、模型回复与工具执行（成功 / 失败）内容块占比，底部柱状图按轮次展示上下文增长与缓存命中比例（悬停查看单轮明细）。
- **当前上下文窗口与工具占用排行**：对比估算总占用与最近一次 API 真实输入 tokens，使用带 `45°` 斜纹自动压缩缓冲区的水平堆叠条展示剩余空间，并按单色阶横条列出最占上下文的工具（区分入参 / 结果 tokens）。
- **上下文浏览器（逐项下钻）**：顶部展示下一次请求 DNA 占比条与即时搜索框（输入关键词自动过滤并展开匹配项），下方手风琴逐项列出系统提示词分段、`CLAUDE.md` 与记忆文件、每个内置工具与 MCP 工具（标注所属 Server 与“已加载 / 按需延迟”状态）、各 Skill / Agent 以及对话消息分项。

![上下文宽屏仪表盘：统计总览、Token 构成环形图与逐轮演进轨迹（浅色）](images/web-ui-context-dashboard-light.png#gh-light-mode-only)
![上下文宽屏仪表盘：统计总览、Token 构成环形图与逐轮演进轨迹（深色）](images/web-ui-context-dashboard-dark.png#gh-dark-mode-only)

![上下文宽屏仪表盘：当前上下文窗口、工具占用排行与上下文浏览器逐项下钻（浅色）](images/web-ui-context-browser-light.png#gh-light-mode-only)
![上下文宽屏仪表盘：当前上下文窗口、工具占用排行与上下文浏览器逐项下钻（深色）](images/web-ui-context-browser-dark.png#gh-dark-mode-only)

## 操作表

快捷键随时可以按 `?` 查看（macOS 上 Ctrl 换成 ⌘）：

![快捷键](images/web-ui-keys.png)

| 位置 | 按键 | 作用 |
| --- | --- | --- |
| 输入框 | `Enter` / `Shift+Enter` | 发送 / 换行；回合进行中按 `Enter` 也能发，消息先标“排队中”，模型在工具调用之间读到 |
| 输入框 | `Ctrl+Enter` | 回合进行中立即发送：中断当前回合（运行中的 shell 转到后台，不会被结束）并马上处理这条和已排队的消息，等同排队消息下方的“立刻发送” |
| 输入框 | `Shift+Tab` | 切换权限模式 |
| 输入框 | `/`、`@` | 任意位置均可触发补全（输入空格或无匹配项时自动退出，不干扰正常输入）；`/` 补全斜杠命令和 skill，`@` 列出可交互任务与 agent、Codex 应用（`@codex-app:<name>`）和本地/SSH 远端工作区文件；`↑` `↓` 选择，`Enter` 或 `Tab` 补全，`Esc` 关闭 |
| 输入框 | 空输入框里 `↑` / `↓` | 调出之前发过的消息，再往前是终端里在同一目录输入过的（与 CLI 共用 `~/.claude/history.jsonl`） |
| 对话 | `Esc` | 回合进行中时中断；排队中的消息连同图片放回输入框 |
| 审批 | `1`–`3`、`↑` `↓` + `Enter`、`Esc` | 直接选一项、移动后确认、拒绝 |
| 页面 | `Ctrl+K` | 展开并聚焦侧栏搜索框，搜索历史会话与归档项目（窄屏时先打开左侧抽屉，`Esc` 清空并收起） |
| 页面 | `Ctrl+Shift+O` | 新对话 |
| 页面 | `Ctrl+.` | 打开右侧 Status |
| 页面 | `?` | 快捷键帮助 |
| 弹窗、菜单 | `Esc` | 关闭最上层的菜单或弹窗，焦点回到打开它的按钮；弹窗里 `Tab` 只在弹窗内循环 |
| 右键菜单 | 菜单上标的字母 | 见“左侧栏” |
| 文件预览 | `Esc`；PDF 里 `←` `→` | 关闭预览；翻页 |

其他鼠标操作：

| 操作 | 作用 |
| --- | --- |
| 用户消息上的“↶ 回退” | 回退到这条消息之前（只回退对话，或连文件改动一起还原，并显示还原了几个文件），原消息放回输入框；只出现在引擎能回退的消息上（本地命令、回合中途发的消息和压缩前的消息没有） |
| 回复下方的 复制 / 重试 / 从这里分支 / 回退 | 复制这条回复；重发上一条提示（带原来的图片）；从这里分出一个新会话（带走一份自己的上传文件，删除原会话不影响它）；回退到这条回复对应的提示之前 |
| 回复下方的 token 数（如 `22k tok`） | 这一轮用了多少 token；鼠标停上去显示输入、缓存读、缓存写和输出 |
| 对话里的文件路径与 GitHub Issue / PR 链接 | 文件提及可直接跳转并在右侧 `会话文件` / `工作区文件` 定位打开；GitHub Issue / PR 自动渲染带状态徽标的图形卡片；受支持的超链接可在内置多标签页快速打开 |
| 核准框的“总是允许”选项 | 文字写明规则存到哪里：本会话、本项目或所有项目 |
| `apply_patch` 卡片 | 列出改动的每个文件，各自显示 Update / Delete / Write 的 diff |
| 团队面板里的队友状态 | 队友一空闲就显示 idle，不用等负责人读到空闲通知 |
| 顶栏“上下文” | 上下文分类明细和自动压缩阈值，可以立即 `/compact` |
| 顶栏“导出” | 把当前对话存成 Markdown，或用浏览器打印成 PDF |
| 左侧栏顶栏折叠按钮 | 桌面端一键折叠/展开左侧导航轨，折叠后左上角悬浮展开按钮 |
| 输入框下方左边 / 右边 | 权限模式菜单 / 模型和思考强度菜单 |
| 左中、中右两栏之间 | 拖动，或聚焦后按 `←` `→`，调整左栏 / 右栏宽度，双击恢复默认；刷新后保留 |
| 输入 `/schedule` `/plugins` `/mcp` `/skills` `/hooks` `/memory` `/model` `/effort` `/stats` `/usage` `/cost` `/config` `/theme` `/keybindings` `/branch` `/fork` | 不发给模型，直接切到全画布定时任务 / 自定义工作区，或打开对应菜单 / 弹窗与发起分支、后台分叉会话 |
| 输入框左边“+” | 上传文件、添加图片、使用 skill、引用工作区文件 |

## 实际输出

一轮里的思考和工具调用折叠成一行“步骤”（改文件的卡片不折叠，diff 照常显示），点开看每一步。对话里还会插入一行行事件：hook 拦截、其他会话发来的消息、Channel 消息（带来源标记）、定时任务触发、mod 日志、后台命令或 workflow 结束、API 重试状态、agent 交回结果或退出；Claude 用 SendMessage 发给任务时显示为“发送给 <任务>”。这些行刷新页面后都还在。

每轮回答下面列出这一轮读过的网页来源（WebSearch、WebFetch 和 deep-research workflow 引用的链接，只保留 http / https）。`/compact` 和 `/recap` 在对话里折叠成一行。TodoWrite 或 TaskCreate / TaskUpdate 建的待办固定在输入框上方，显示“待办 1/2”和正在做的那一项；两项之间显示“下一项：…”，全部做完才显示“全部完成”。

导出的 Markdown 带工具调用摘要和来源列表；打印成 PDF 时去掉侧栏和输入框，不论当前外观和配色，一律白底黑字，代码高亮用浅色，深色外观下的 Mermaid 图换成浅色版本。

`claude web --dangerously-allow-local-network` 启动时额外打印每个局域网地址的登录链接，并在 stderr 给出警告：

```text
Claude web UI: http://127.0.0.1:33777/?token=…
  on your network: http://192.168.1.20:33777/?token=…
Sessions start in ~/.claude/web/workspace and run with your local credentials and full access to this machine. Press Ctrl+C to stop.

WARNING: --dangerously-allow-local-network is on.
Anyone on your local network who gets the URL above can run commands on this machine as you.
Connections from loopback, private (RFC 1918), link-local, CGNAT and ULA addresses are accepted; others are refused.
Traffic is plaintext HTTP: others on the same network can read it, including the token. Use --tls-cert/--tls-key to encrypt it.
```

## 命令行参数

```text
claude web [--port <n>] [--host <ip>] [--workspace <dir>] [--no-open]
           [--idle-timeout <ms>] [--max-sessions <n>]
           [--dangerously-allow-local-network] [--trusted-host <host>...]
           [--tls-cert <file> --tls-key <file>] [--preview-origin <url>...]
           [--plugin-dir <path>...]
```

| 参数 | 默认值 | 作用 |
| --- | --- | --- |
| `--port <n>` | 上次的端口（第一次随机） | 监听端口；不指定时沿用上次运行的端口，被占用时随机；`0` 表示随机 |
| `--host <ip>` | `127.0.0.1` | 绑定地址；loopback，或者同时加 `--dangerously-allow-local-network` 时的局域网地址 |
| `--workspace <dir>` | `~/.claude/web/workspace` | 新会话默认的工作目录 |
| `--no-open` | 打开浏览器 | 只打印地址（SSH 会话里自动不打开） |
| `--idle-timeout <ms>` | `600000`（10 分钟） | 没有标签页连着的会话多久后结束；`0` 表示不结束 |
| `--max-sessions <n>` | `8` | 同时运行的会话上限；`0` 表示不限 |
| `--plugin-dir <path>` | 无 | 每个会话都加载这个插件目录或 .zip（可重复）。写在 `web` 前的 `--plugin-dir`、`--plugin-url`、`--settings`、`--setting-sources` 也会传给每个会话，相对路径按启动目录解析 |
| `--dangerously-allow-local-network` | 关闭 | 监听所有网卡，接受局域网来源的连接；token 登录仍然需要 |
| `--trusted-host <host>` | 无 | 额外接受的 Host 头（可重复），例如反向代理或自定义域名 |
| `--tls-cert <file>` / `--tls-key <file>` | 无 | PEM 证书和私钥，必须同时给；给了以后只走 https / wss，cookie 加 `Secure` |
| `--preview-origin <url>` | 无 | 预览栏还可以在框架里显示的 http(s) 来源（本机 loopback 上的开发服务器默认就能预览） |

Ctrl+C 或 SIGTERM 会停止服务、结束所有会话并删除 `~/.claude/web.lock`。

## 设置文件

`claude web` 不读写命令行用的 `~/.claude/settings.json` 和 `~/.claude.json`，改用 `~/.claude/web/settings.json` 和 `~/.claude/web/.claude.json`；桌面应用用 `~/.claude/desktop/` 下的同名文件。网页里改的 base URL、界面名称、`/config` 配置项、记忆开关，会话里的 `/config`、`/model` 等写进的设置，都只留在这一份里，终端里的 claude 看不到，反过来也一样。

- **首次启动。** 文件不存在时，启动时把这次本来会用的文件复制过来（`CLAUDE_CONFIG_DIR` 和 cowork 模式照常生效）；那份文件也不存在时写 `{}`。之后两边各改各的，不再同步；要重新从命令行那份复制，删掉 web 这份再启动。复制的文件权限 0600。
- **怎么认出是 web。** 命令行解析到 `web` 子命令时才用这一份，`web` 前面写了哪些 root 选项（`--model`、`--debug`、`--add-dir` 等）都不影响；`web` 后面带 `--stdio` 的是桌面应用。其他子命令和普通的 `claude`、`claude -p` 照旧用命令行那一份。
- **`--settings` 和 `--setting-sources`。** 写在 `web` 前时照常生效，也传给每个会话。`--settings` 指定的文件只读，网页和会话里的修改都写进 `~/.claude/web/settings.json`（桌面应用是 `desktop/`），不写那个文件，也不写命令行那一份；同一个键在 `--settings` 里有值时，它的优先级更高，网页里改了也以它为准。
- **会话。** `claude web` 起的每个会话都继承环境变量 `CLAUDE_CODE_SETTINGS_PROFILE=web`（桌面应用是 `desktop`），所以会话和会话里用 Bash 运行的 `claude` 读写的也是这一份。终端里直接启动的 claude 不受影响。启动前自己设了这个变量的，按设的值；设为空字符串就用命令行那一份。
- **仍然共用的。** OAuth 登录凭据（钥匙串或 `.credentials.json`）、macOS 钥匙串里的 API key、会话记录、插件目录、项目的 `.claude/settings*.json` 和 managed settings 都不变。Linux 和 Windows 上网页里保存的 API key 存在 `.claude.json` 的 `primaryApiKey`，所以只在 web 那份里。
- **命令行那份 settings.json 仍受保护。** 会话里的工具改它和改自己的设置文件一样需要确认，沙箱也不允许写。

## 安全模型

- **登录**：启动时生成一次性随机 token，`/?token=…` 校验通过后换成 HttpOnly、`SameSite=Strict` 的签名 cookie，再重定向去掉 token。签名密钥和上次的端口存在 `~/.claude/web/server.json`（权限 0600），所以重启 `claude web` 后已登录的标签页继续可用；两者和 cookie 一样 7 天后过期，届时重新生成，需要重新登录；删掉这个文件就让所有浏览器重新登录。token 每次启动重新生成。没有 cookie 的页面请求返回 401 和“请打开终端里打印的地址”。
- **Host 和 Origin**：只接受本机名字（加上 `--trusted-host`，局域网模式下再加本机的局域网地址）作为 Host，防 DNS rebinding；会改状态的请求和所有 WebSocket 握手必须带同源 Origin，`Sec-Fetch-Site: cross-site` 一律拒绝。
- **来源地址**：任何模式下都只服务 loopback 和局域网来源（RFC 1918、链路本地、CGNAT、IPv6 ULA），其他地址直接 403。
- **局域网访问**：必须在启动时加 `--dangerously-allow-local-network`，网页里不能打开。局域网里拿到地址的人就能以你的身份在这台机器上跑命令；没有 TLS 时流量（包括 token）是明文。
- **CSP**：`script-src 'self'`，不允许内联脚本和外部来源，`frame-ancestors 'none'`，并加 `nosniff`。服务端未捕获的错误只返回纯 JSON 500，不暴露源码和路径。
- **文件 API**：只给出本会话上传目录、会话工作目录里的文件和这个会话的工具读写过的文件，符号链接解析后再判断；claude 配置目录（`~/.claude/web` 除外）和 `.env`、`*.pem`、`*.key`、`.credentials.json` 等凭据文件永远不给。HTML、SVG、JS 一律按纯文本返回，不会作为本站页面执行。视频与媒体文件支持 `Accept-Ranges: bytes` 与 `206 Partial Content` 任意位置拖动；图片与大文件上传同时支持流式分块与显式 `Content-Length`。
- **账号接口**：`GET /api/account` 不返回 key，只返回末 4 位；Base URL 只接受不带账号、查询串和片段的 http / https 地址。
- **MCP Apps**：MCP 工具的 `ui://` 页面跑在沙箱 iframe 里（不透明 origin，读不到本站 cookie 和 API），未在资源里声明 CSP 时不能联网；页面只能调用同一个 server 的工具，只给页面用或只读的工具直接执行，其他先确认。
- **会话权限**：网页里的会话和终端里一样走权限确认；以 root 运行（没有 `IS_SANDBOX`）时不提供 bypass 模式。打开浏览器的子进程不继承 API key 等环境变量。

## 体积

页面在构建时打包进 CLI 和单文件二进制（`scripts/build-web.mjs` 生成 `web/dist/assets.json`），运行时不读磁盘。shiki 语法、KaTeX、Mermaid、pdf.js、mammoth、exceljs 都按需加载。`make release-check` 会运行 `scripts/check-web-size.mjs`，嵌入的资源超过预算时失败。

## 已知限制

- 工具卡片不显示耗时（stream-json 里没有这个字段）。
- 右侧 `Tmux` 面板只展示交互式终端（主会话开的终端显示“主会话”）；Cron 定时任务统一在左侧 `#schedule` 全画布工作区管理。
- 设置的用量页没有首 token 延迟和重试次数。
- macOS 上 API key 存进登录钥匙串，所以 e2e 在 macOS 上跳过账号用例。

完整设计见 [设计文档](../design/claude-web.md) 与 [多卡片悬浮工作台设计](../design/web-desktop-workbench-ui.md)，交互演示站点可在本地通过 `cd site && bun build.ts --serve` 在线体验。

截图来自 `make build` 产出的 `./built-claude`，在 1440×900（手机图为 390×844）的 Chromium（Playwright）里实际操作得到，HOME 是临时目录；模型请求打到本地脚本化的假 Messages API（同 `src/web/web.binary.test.ts`），所以画面里的回复不代表真实模型输出，临时目录路径保留原样。
