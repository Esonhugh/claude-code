# 桌面应用（Electron，实验性）

<!-- lang: zh-Hans -->

> 英文名：`desktop-app` · 领域：界面与交互 · [返回功能索引](README.md)

## 这是什么

`desktop/` 子项目用 Electron 把 [Claude Web](web-ui.md) 打包成 Windows、macOS 和 Linux 桌面应用。窗口采用**多卡片悬浮工作台（Floating Multi-Sheet Workbench）**界面，提供与 `claude web` 完整对齐的体验：左侧沉降导航轨集成 `New Conversation`、`Schedule`（`#schedule` 定时任务全画布 + 服务端常驻 Cron 守护）、`Customization`（`#customize` 七分栏扩展中心，含缺失 `CLAUDE.md` 一键创建）、可折叠的 `Projects`（以四方块图标区分协调者项目，直接按本地文件夹 / SSH 主机位置分组）与 `Recent Conversation`，支持桌面端一键折叠侧栏；设置弹窗收敛为三页签（`常规` / `用量` / `配置 (/config)`），支持 3 作用域隔离（`Desktop 全局` `~/.claude/desktop/`、`项目共享`、`项目本地`，不碰 CLI `~/.claude/`）、手动批量保存（`保存更改 (N)` / `放弃更改`）、多会话双向实时同步与保存即进程内热重载（零子进程重启）；主对话区支持任意位置触发 `/` 与 `@` 补全、文件/PR/Issue 卡片渲染与内置多标签页预览（弹窗打开时自动遮挡隐藏原生 `BrowserView`），以及右侧可左右滑动与增删的标签栏（可视化 `上下文` `/context`、交互式 xterm `Terminal` 与 `Tmux`、固定 `Worker` 首标签、`/branch` 与 `/fork` 和 `MCP App` / [Mods](mods.md) 同级页签）。

应用内带一份 `claude` binary，启动时以 `claude web --stdio` 运行它，页面与它之间的 HTTP 请求、大文件/图片流式上传、视频 `206 Partial Content` 分段拖动以及 WebSocket 会话连接均走 stdin/stdout，不监听任何端口，也不需要终端里打印的登录地址；并支持直接从起始页或侧栏连接并控制远端 **SSH 主机**上的会话与工作区。

目前是实验性功能：随 `v*` tag 自动发布四平台安装包到 GitHub Release（也可从源码构建）；安装包未签名。

<details lang="en"><summary>English</summary>

> Name: `desktop-app` · Area: UI and interaction · [Back to index](README.md)

## What it is

The `desktop/` subproject packages [Claude Web](web-ui.md) as a Windows, macOS and Linux desktop app with Electron. The window delivers the **Floating Multi-Sheet Workbench** UI: a recessed desktop sidebar with `New Conversation`, full-canvas `Schedule` (`#schedule` with server-side Cron daemon), 7-tab `Customization` (`#customize`, including one-click `CLAUDE.md` creation), collapsible `Projects` (distinguishing four-squares Coordinator projects across local folder and SSH host groups), `Recent Conversation`, and desktop sidebar collapse; 3-tab Settings (`General` / `Usage` / `Config (/config)`) with 3-scope isolation (`Desktop global` `~/.claude/desktop/`, `Project shared`, `Project local`, leaving CLI `~/.claude/` untouched), manual batch save (`Save changes (N)` / `Discard`), multi-session live sync, and zero-restart in-process hot reload on save; inline mid-line `/` and `@` completions, rich file/GitHub PR/Issue mentions, and multi-tab built-in preview (`BrowserView` automatically hides behind portaled dialogs/menus); plus the horizontally scrollable right-panel tab bar (visual `Context` `/context`, interactive xterm `Terminal` & `Tmux`, pinned `Worker` tab, `/branch` & `/fork`, and peer `MCP App` & [Mods](mods.md) tabs).

The app ships its own `claude` binary and runs it as `claude web --stdio`: HTTP requests, chunked image/file uploads, HTTP `206 Partial Content` video range seeking, and session sockets all flow over stdin/stdout without listening on any port or opening a login URL. You can also launch and control remote **SSH host** sessions and workspaces directly from the Desktop StartPage or Sidebar.

It is experimental: unsigned installers for macOS arm64, Linux x64/arm64 and Windows x64 are published to GitHub Releases on each `v*` tag (and can also be built from source).

</details>
<details lang="zh-Hant"><summary>繁體中文</summary>

> 英文名：`desktop-app` · 領域：介面與互動 · [返回功能索引](README.md)

## 這是什麼

`desktop/` 子專案用 Electron 把 [Claude Web](web-ui.md) 打包成 Windows、macOS 和 Linux 桌面應用。視窗採用**多卡片懸浮工作台**介面：左側沉降導覽軌整合 `New Conversation`、全畫布 `Schedule`（`#schedule` + 伺服端 Cron 守護）、七分欄 `Customization`（`#customize`，含缺失 `CLAUDE.md` 一鍵建立）、可摺疊 `Projects`（以四方塊圖示區分協調者專案，直接依本機資料夾 / SSH 主機位置分組）、`Recent Conversation` 以及桌面側欄收合；設定彈窗收斂為三頁籤（`一般` / `用量` / `設定 (/config)`），支援 3 作用域隔離（`Desktop 全域` `~/.claude/desktop/`、`專案共享`、`專案本機`，不碰 CLI `~/.claude/`）、手動批次儲存（`儲存變更 (N)` / `放棄變更`）、多會話雙向即時同步與儲存即行程內熱重載（零子行程重啟）；主對話區支援任意位置觸發 `/` 與 `@` 補全、檔案/GitHub PR/Issue 卡片與內建多標籤頁預覽（彈窗開啟時自動隱藏原生 `BrowserView`）；右側提供可橫滑增刪的標籤列（視覺化 `上下文` `/context`、互動式 xterm `Terminal` 與 `Tmux`、固定 `Worker` 首標籤、`/branch` 與 `/fork` 以及 `MCP App` / [Mods](mods.md) 同級頁籤）。

應用內帶一份 `claude` binary，啟動時以 `claude web --stdio` 執行它，HTTP 請求、分塊圖片/檔案上傳、影片 `206` 分段拖動與會話連線均經 stdin/stdout 傳輸，不監聽任何埠，也不需要終端印出的登入網址；同時支援直接從桌面端連線並操作遠端 **SSH 主機**上的會話與工作區。

目前是實驗性功能：隨 `v*` tag 自動發佈四平台安裝包到 GitHub Release（也可從原始碼建置）；安裝包未簽名。

</details>

## 什么时候用

- 想要一个独立窗口用 Claude Web，从 Dock、开始菜单或桌面菜单打开，不占浏览器标签页。
- 不希望本机多开一个 HTTP 端口：桌面应用的 claude 只通过管道和应用通信，别的程序连不上它。
- 需要在桌面端图形化管理本地目录、协调者项目、远端 SSH 主机以及 Cron 定时任务与各类插件/MCP/Skills/Hooks/Mods。
- 浏览器里已经开着 `claude web`，还想再开一个窗口：桌面应用不检查是否已有 `claude web` 在运行，两者可以同时跑。

只在浏览器里用、或者要从另一台设备访问时，直接用 `claude web` 即可，见 [Claude Web](web-ui.md)。

## 快速上手

**第 1 步：下载或构建。** 可以直接从 [GitHub Releases](https://github.com/Esonhugh/claude-code/releases/latest) 下载对应平台的安装包（连同 `SHA256SUMS.txt` 一起发布），或在仓库根目录自行构建（需要 Bun）：

```sh
make desktop
```

它先 `make build` 得到 `./built-claude`，再把这个 binary 复制到 `desktop/sidecar/`，用 electron-builder 打出本平台的安装包，放在 `desktop/release/`。electron-builder 只能打运行它的平台，所以每个平台要用自己的 binary 各打一次：推送 `v*` tag 时，`.github/workflows/release.yml` 会在四个平台上完成构建、桌面单测与 E2E 验证，并将安装包随 `SHA256SUMS.txt` 发布到 GitHub Release；`.github/workflows/desktop.yml` 用于 PR 改动 `desktop/**` 或手动触发时的独立打包与 artifact 检查。

| 平台 | 架构 | 产物文件 | 说明 |
| --- | --- | --- | --- |
| Windows | x64 | `claude-code-desktop-<版本>-win-x64.exe` | NSIS 安装程序（可以选安装目录） |
| macOS | arm64 | `claude-code-desktop-<版本>-mac-arm64.dmg`、`claude-code-desktop-<版本>-mac-arm64.zip` | Apple Silicon 磁盘镜像 / 压缩包 |
| Linux | x64 | `claude-code-desktop-<版本>-linux-x86_64.AppImage`、`claude-code-desktop-<版本>-linux-amd64.deb` | AppImage / Debian 安装包 |
| Linux | arm64 | `claude-code-desktop-<版本>-linux-arm64.AppImage`、`claude-code-desktop-<版本>-linux-arm64.deb` | AppImage / Debian 安装包 |

版本取 Makefile 的 `VERSION`（发布时对应 tag 版本）。

**第 2 步：安装并打开。** 安装包没有签名。macOS 上第一次打开要在应用上右键选“打开”。应用图标是陶土色圆角方块上的像素蟹（`desktop/build/icon.png`，和网页侧边栏的 Clawd 同形），窗口标题是 Claude Code。应用只运行一个实例，再次打开只会把已有窗口切到前面。

**第 3 步：登录并开始对话。** 窗口里是悬浮式多卡片起始页，不需要 token 或 cookie。账号、认证、侧栏工作区（`Projects` / `Recent Conversation` / `#schedule` / `#customize`）、SSH 远端主机和设置的用法和浏览器里相同，见 [Claude Web](web-ui.md) 与 [SSH Remote](ssh-remote.md)。Claude 账号登录时，授权页交给系统浏览器打开，应用里不会多出窗口。

**第 4 步：外观。** 设置 → 常规 → 外观选跟随系统、浅色或深色后，窗口的标题栏、菜单和滚动条也跟着变，下次启动在建窗口前就按上次的选择设置，页面载入前窗口背景是 clay 配色的背景色（浅色 `#faf9f5`、深色 `#1f1d1a`），不会先闪白。

在 `~/.claude/desktop/icon.png` 放入 PNG 文件，退出并重启桌面应用，即可替换页面左上角的品牌图标。设置了 `CLAUDE_CONFIG_DIR` 时，用该目录下的 `desktop/icon.png`；桌面和浏览器的图标配置互不影响。支持的尺寸和默认回退见 [自定义品牌图标](web-ui.md#自定义品牌图标)。这不会改动 Dock、开始菜单或安装包图标。

不想打安装包、只想在仓库里跑一下：

```sh
make build                  # 得到 ./built-claude
make desktop-start          # 复制到 desktop/sidecar/，安装依赖并打开应用
```

也可以手动指定 binary：

```sh
cd desktop
bun install
CLAUDE_DESKTOP_SIDECAR=../built-claude bun run start
```

## 命令速查

在仓库根目录：

| 命令 | 作用 |
| --- | --- |
| `make desktop` | `make build`，再打出本平台的安装包到 `desktop/release/` |
| `make desktop-package` | 用已经构建好的 binary 打安装包 |
| `make desktop-start` | 用这个 binary 打开应用 |
| `make desktop-test` | 在 `desktop/` 里跑 `bun test` |
| `make desktop-e2e` | 打开应用做端到端检查；Linux 没有显示器时用 `xvfb-run` |
| `make clean-desktop` | 删除 `desktop/sidecar/` 和 `desktop/release/` |

默认用 `./built-claude`；`make` 时 `DESKTOP_SIDECAR=<路径>` 换成别的 binary。

在 `desktop/` 里：

| 命令 | 作用 |
| --- | --- |
| `bun run stage [<路径>]` | 把 binary 复制到 `desktop/sidecar/`，默认 `../built-claude` |
| `bun run start` | 打开应用；设了 `CLAUDE_DESKTOP_SIDECAR` 时用它指向的 binary，否则用 `desktop/sidecar/` 里的 |
| `bunx electron-builder --publish never` | 打安装包 |
| `bun test` | 单元测试 |
| `bun run e2e` | 端到端检查 |

## 和浏览器里的 claude web 有什么不同

- **不监听端口。** HTTP 请求和会话 WebSocket 以带 `\x1eclaude-web ` 前缀的 JSON 行走 stdin/stdout，body 用 base64 并在上传时正确补齐 `Content-Length`（避免向 Worker/会话粘贴上传图片时报 `411 Content-Length Required`），视频与大文件读取完整支持 `Range` / `206 Partial Content` 与 `Accept-Ranges: bytes`，拖动进度条不卡死。应用关掉管道时 claude 退出。唯一的例外是 Claude 登录进行中：和命令行 `/login` 一样，claude 为 OAuth 回调在 `localhost` 上临时监听一个端口，取消后关闭。
- **Desktop over SSH 远端访问与控制。** 在桌面起始页或侧栏可直接选择 `~/.ssh/config` 或 `sshConfigs` 中的远端 Linux 主机发起会话：模型凭据仍留在本机，认证代理自动按「`ControlMaster -R` Unix Socket → `CLAUDE_CODE_SSH_STDIO_PROXY=1` 透明 Stdio Tunnel」二级回退；远端工作区文件树、图片/文件上传、右侧预览与会话生命周期管理与本地会话一致，且侧栏自动以主机图标归类。
- **不用登录地址。** 管道只有启动它的应用能访问，所以不检查登录 cookie；Host（`claude-desktop`）和 Origin 照常检查。不写 `~/.claude/web/server.json`，也不检查是否已有 `claude web` 在运行。
- **页面地址是 `claude-app://app/`。** 会话连接经 preload 暴露的 `window.claudeDesktop` 转给 claude，只接受应用主框架、`/api/` 开头的路径；刷新或离开页面时关闭这一页的连接，之后可以重新连上同一个会话。Chromium 转给自定义协议的请求不带 Origin，应用按发起请求的框架补上：GET、HEAD 以外的请求里，页面自己的 fetch 带应用的 Origin，预览页面等其他框架的 fetch 带它们自己的 Origin，表单提交等其他请求的 Origin 是 `null`，服务端照常拒绝后两种。
- **外部链接、内置多标签页预览与原生视图遮挡联动。** 跳到应用以外的 http(s) 地址默认交给系统浏览器打开；工作区预览与支持的链接也可在右侧内置多标签页中快速查看；当 `document.body` 下打开 Portal 弹窗或菜单时，原生 `BrowserView` 会自动临时隐藏以避免遮挡前端交互；只有应用页面能申请剪贴板、通知等权限。
- **意外退出。** claude 进程意外退出时，应用弹出 `claude stopped unexpectedly (<退出码或信号>)` 对话框，附上最后 20 行日志，然后退出。
- **环境变量与 `CI=true` 托管认证隔离。** 从 Dock 或桌面菜单打开的应用拿不到登录 shell 的 `PATH` 和 export，应用启动时用 `$SHELL -ilc` 配合边界 marker 解析一次登录 shell 的环境（10 秒超时，失败时用应用自己的环境；Windows 不做这一步）。GUI 入口（`claude web` 与 `--stdio`）注入 `CLAUDE_CODE_WEB_MANAGED_AUTH=1`，在宿主机设了 `CI=true` 时仍正常启动并保持认证弹窗可用，同时保留官方 CLI 在 `CI=true` 下的快速失败契约。
- **配置目录相同，设置文件分开。** 应用里的 claude 和命令行一样使用 claude 配置目录（默认 `~/.claude`），会话记录、项目（`~/.claude/web/projects.sqlite`）和上传文件（`~/.claude/web/uploads/`）与浏览器里的 `claude web` 是同一份。settings.json 和 `.claude.json` 用 `~/.claude/desktop/` 下自己的一份，首次启动时从命令行那份复制，规则见 [Web UI 的设置文件](web-ui.md#设置文件)。
- **外观保存在应用自己的目录。** 网页设置里的外观通过 `window.claudeDesktop.setTheme(mode)` 告诉应用（只接受 `system`、`light`、`dark`），存进 Electron userData 目录的 `appearance.json`；文件缺失或损坏时按 `system`。

## 实际输出

以下来自 PR #1448、PR #1736–#1740、PR #1799、PR #1801、PR #1804、PR #1806、PR #1808、PR #1811、PR #1812 与 PR #1814 的验证（桌面构建、Playwright E2E 与真实 Electron 交互式套件）：

- 应用运行时 claude 没有 TCP 监听（`lsof` 确认）。
- 从预览 iframe（`http://127.0.0.1:*`）向 `claude-app://app/api/sessions` 发 no-cors fetch 或表单 POST，服务端返回 403（`untrusted origin`）；带 CORS 的 fetch 被 Chromium 直接拦下。
- 页面加载后控制台没有 CSP 报错；新建会话发消息能收到回复；`electron-builder --mac` 产出 dmg 和 zip，打包后的 `.app` 从 `Resources/sidecar/` 启动 claude；强制结束应用后没有残留进程。
- 通过 Electron sidecar stdio 传输验证了多卡片悬浮工作台（`#customize` 七分栏、`#schedule` Cron CRUD 与常驻守护、折叠 `Projects` 拆分四方块协调者与本地目录/SSH 主机分组、右键菜单与侧栏折叠）、右侧 `MCP App`/`Mods` 同级页签、3 作用域交互式 `/config` 手动批量保存与进程内热重载、`BrowserView` 弹窗遮挡联动、向 Worker 上传图片无 `411 Content-Length Required` 报错、视频 `206` 任意位置快进回放、Desktop over SSH 真实远端连接与生命周期清理，以及 `/branch` 与 `/fork`。

`desktop/e2e.mjs`（`make desktop-e2e`）在 CI 的四个平台上用临时配置目录打开应用，检查页面渲染、新建会话、会话连接开关、Mod 和 MCP App 在各自的框架里运行、登录页交给系统浏览器、MCP App 读不到应用 API 和 `window.claudeDesktop`、预览页面的写请求被拒绝、`setTheme` 改变原生外观。

## 已知限制

- 实验性，安装包未签名，没有自动更新。
- 桌面端与网页共享 DOM/CSS Mods 渲染通道：专有 GPU `Shader` 仍走 `<Svg>` 回退，完整 GPU 着色管线尚未独立接入。
- 只在 macOS 实机上手动验证过；Windows 和 Linux 主要经由 CI 构建、测试及 Electron/Xvfb 端到端套件验证。
- 下载和打印没有在桌面应用里专门验证过。
- Windows 上结束应用时，会话的子进程可能残留。

源码和更多构建说明见 [`desktop/README.md`](../../desktop/README.md)。
