# SSH Remote

<!-- lang: zh-Hans -->

> 英文名：`ssh-remote` · 领域：远程执行 · [返回功能索引](README.md)

## 这是什么

代码在服务器上，但你想在本机终端、浏览器（`claude web`）或桌面应用里用 Claude？SSH Remote 会：

1. 通过 SSH 连上远端，自动把匹配架构的 Claude Code 程序放上去（远端不用安装任何东西）；
2. 在远端运行 Claude 的「执行端」：读写文件、跑命令、加载远端的 skill / MCP / 设置；
3. 本机只负责显示界面、权限确认和中断；
4. 模型请求经安全通道回到本机，由本机加上认证再发出——**API key、登录凭据不会复制到远端**；认证代理采用**两级回退**（优先 `ControlMaster` 复用 `-R` 反向 Unix Socket，远端 `sshd` 禁用端口/套接字转发时自动平滑降级为 `CLAUDE_CODE_SSH_STDIO_PROXY=1` 透明 Stdio Tunnel）。

终端侧 `claude ssh` 只支持交互式 TUI（不支持 `-p`）；网页端与桌面端可直接在起始页或侧栏选择 SSH 主机启动与恢复远端会话。

<details lang="en"><summary>English</summary>

> Name: `ssh-remote` · Area: Remote execution · [Back to index](README.md)

## What it is

The code is on a server but you want to use Claude from your local terminal, browser (`claude web`), or Desktop app? SSH Remote:

1. connects over SSH and uploads a Claude Code build for the remote architecture (nothing needs to be installed there);
2. runs Claude's worker on the remote host: it reads and writes files, runs commands, and loads the remote skills, MCP servers and settings;
3. keeps only the UI, permission prompts and interrupts on your machine;
4. routes model requests back to your machine so local credentials inject auth—**API keys and sign-in credentials are never copied to the remote host**—using a clean **two-tier fallback** (`ControlMaster` `-R` reverse Unix socket first, transparently falling back to `CLAUDE_CODE_SSH_STDIO_PROXY=1` Stdio Tunnel when remote `sshd` disables forwarding).

CLI `claude ssh` supports interactive TUI only (no `-p`); Web and Desktop apps can also launch and resume SSH host sessions directly from the StartPage and Sidebar.

</details>
<details lang="zh-Hant"><summary>繁體中文</summary>

> 英文名：`ssh-remote` · 領域：遠端執行 · [返回功能索引](README.md)

## 這是什麼

程式碼在伺服器上，但你想在本機終端、瀏覽器（`claude web`）或桌面應用裡用 Claude？SSH Remote 會：

1. 通過 SSH 連上遠端，自動把匹配架構的 Claude Code 程式放上去（遠端不用安裝任何東西）；
2. 在遠端執行 Claude 的「執行端」：讀寫檔案、跑命令、載入遠端的 skill / MCP / 設定；
3. 本機只負責顯示介面、權限確認和中斷；
4. 模型請求經安全通道回到本機，由本機加上認證再發出——**API key、登入憑據不會複製到遠端**；認證代理採用**兩級回退**（優先 `ControlMaster` 複用 `-R` 反向 Unix Socket，遠端禁用轉發時自動降級為 `CLAUDE_CODE_SSH_STDIO_PROXY=1` 透明 Stdio Tunnel）。

終端 `claude ssh` 只支援互動式介面（不支援 `-p`）；網頁端與桌面端亦可在起始頁或側欄直接啟動與恢復 SSH 主機會話。

</details>

## 快速上手

```bash
claude ssh user@example.com              # 默认目录
claude ssh my-ssh-alias ~/project        # ~/.ssh/config 里的别名 + 远端目录
claude --model gateway-model ssh managed-config-id /srv/project
```

连上后欢迎画面的目录后面写着 `in <主机>`。之后就像本地一样使用，工具都在远端执行：

![远端执行](images/ssh-remote-run.png)

`@` 补全的是**远端**的文件：

```text
❯ @ap
  + api/
  + api/server.ts
```

退出时打印完整的续接命令，下次直接粘贴即可回到同一个远端会话：

```text
Resume this session with:
claude ssh localhost /tmp/claude-0/sc --resume ed884af4-0aaa-447c-bd54-88afacca8e09
```

## 常用的连接写进设置

```json
{
  "sshConfigs": [
    {
      "id": "managed-config-id",
      "name": "Managed Linux",
      "sshHost": "user@example.com",
      "sshPort": 2222,
      "sshIdentityFile": "/path/to/private-key",
      "startDirectory": "~/project"
    }
  ]
}
```

之后 `claude ssh managed-config-id` 即可；配置好的主机也会自动出现在 `claude web` 与桌面应用的 SSH 主机列表中。

## 哪些在本机、哪些在远端

| 本机 | 远端 |
| --- | --- |
| 界面（TUI / Web / Desktop）、权限确认、Esc 中断 | 文件读写、Bash、`!命令` |
| 模型认证（Anthropic OAuth / API key、OpenAI、Gemini API key、自定义 header、代理） | tools、skills、plugins、hooks、MCP |
| `--settings`、`sshConfigs`、provider 选择 | 项目上下文、文件索引、会话记录 |

权限选择、`/yolo`、Shift+Tab 切模式、永久规则、额外工作目录都会同步到远端。

## 两级认证代理回退、Web / 桌面端集成与安全加固

- **简洁两级认证回退（PR #1799）**：本机启动时优先使用 `ControlMaster` 复用连接并通过 `-R` 反向 Unix Domain Socket 承载模型请求；当远端 `sshd` 禁用 `AllowStreamLocalForwarding` / 端口转发或受限容器无法绑定远端 socket 时，自动回退为 **透明 Stdio Tunnel**（设置 `CLAUDE_CODE_SSH_STDIO_PROXY=1` 也可显式强制启用），直接经 SSH stdio 通道承载代理请求，无需在远端打开监听端口，也不复制任何凭据。
- **Web 与桌面端 SSH 主机控制、镜像与分叉（PR #1804、#1808、#1812、#1814）**：在 `claude web` 与 Electron 桌面应用的起始页或侧栏可直接选择 SSH 主机和远端目录启动会话（未显式选模型时自动透传宿主默认模型）；侧栏 `Projects` 分区自动以主机图标按目标 SSH 主机归类对话，支持浏览远端工作区文件树、文件预览、粘贴上传附件、远端 transcript 镜像（`~/.claude/web/ssh-transcripts/`）以及 SSH 后台分叉（`POST /api/history/:id/fork`，含 `onSSHReady` 与 `projectId` 同步）和退出时完整进程清理。
- **交互式 TUI 完整对等、3 次自动重连与零本地污染（PR #1812、#1814）**：
  - 支持富文本远端权限弹窗（Edit diff / Write / Bash / ExitPlanMode）、`macOS` 远端目标，以及 `--autocompact` 远端透传；
  - 将 `model`、`mcp`、`context`、`rewind`、`diff`、`cd`、`reconnect`、`effort`、`autocompact`、`clear` 纳入本地 RPC 委派（`/model` 更新 `mainLoopModelForSession`，`/autocompact` 与 `/effort` 仅更新远端并回传 `StatusLine`，**不写入**本机 `settings.json`）；
  - 断线时按 `[1s, 3s, 6s]` 自动执行 **3 次退避重连**（也可手动输入 `/reconnect`），并自动重放 `model`、`permissionMode`（非 bypass 时显式清除 `dangerouslySkipPermissions: false`）、`effortLevel` 与 `autoCompactWindow`；
  - 无头/远端 `QueryEngine.ts` 在 `/clear` 时原地清空消息数组并同步重置屏幕/费用/cwd 与新 `session_id`；终端下执行 `/fork` 会明确提示改由 Web/桌面端侧栏发起分叉。
- **传输与解析安全加固（PR #1805 / #1806）**：所有 SSH 调用均以 `--` 与严格参数校验防止以 `-` 开头的 host/路径触发 SSH 选项注入，强制校验路径与工作区边界、阻止危险 `ProxyCommand` 透传，并在断线、主机密钥未信任及远端权限错误时给出明确诊断提示。

## 远端程序从哪来

启动时探测远端架构，部署 `linux-x64-baseline`、`linux-arm64` 或对应的 macOS 目标二进制：

- 本机程序旁的 `dist/release/` 里有对应文件时直接用；
- 否则从 GitHub Release 下载，**必须**通过 `SHA256SUMS.txt` 校验，校验不过拒绝启动；
- 远端缓存在 `~/.cache/claude-ssh/<版本>/<架构>/claude`。

## 限制

- 终端命令行 `claude ssh` 只支持交互式界面（不支持 `-p`），也不支持在终端内直接执行 `/fork`（请改用 Web/桌面端侧栏分叉）；
- 连续 3 次自动重连失败后才退出会话，可使用退出时打印的 `--resume` 命令重新进入，或直接在 Web / 桌面端原会话卡片恢复；
- 终端 `claude ssh` 不在本地保存第二份可 resume transcript（Web / 桌面端会维护只读镜像缓存用于离线预览）。

## 命令选项

```text
Usage: claude ssh [options] <host> [dir]
  --dangerously-skip-permissions  Skip all permission prompts on the remote (dangerous)
  --permission-mode <mode>        Permission mode for the remote session
  --local                         e2e test mode — spawn the child CLI locally (skip ssh/deploy)
```

## 说明

画面来自 `claude ssh --local`（跳过 SSH 和部署、在本机启动执行端，但走同一套认证代理和 socket 通道），所以主机名显示为 `local`；采集环境没有远端主机。模型回复由测试用假 API 生成。下方「详细说明」保留实现细节。

## 详细说明

以下内容自原 README 迁入，保持原文。

#### SSH Remote

`claude ssh` 在远端 Linux 主机执行 Claude child 与 tools，本地继续渲染 TUI、处理 permission prompt 和 interrupt：

```bash
claude ssh user@example.com
claude ssh my-ssh-alias ~/project
claude --model gateway-model ssh managed-config-id /srv/project
```

host 可以是 `user@host`、`~/.ssh/config` alias，或 settings 中的 `sshConfigs` ID：

```json
{
  "sshConfigs": [
    {
      "id": "managed-config-id",
      "name": "Managed Linux",
      "sshHost": "user@example.com",
      "sshPort": 2222,
      "sshIdentityFile": "/path/to/private-key",
      "startDirectory": "~/project"
    }
  ]
}
```

启动时会探测 Linux architecture，按当前版本选择并部署 `linux-x64-baseline` 或 `linux-arm64` binary。若当前可执行文件旁的 `dist/release/` 下存在对应的 `claude-code-v<version>-<target>` artifact，会直接使用（不做 checksum 校验）；不存在时才回退到 GitHub Release，且下载必须同时提供对应 asset 与 `SHA256SUMS.txt`，checksum 缺失或不匹配时拒绝启动。remote cache 位于 `~/.cache/claude-ssh/<version>/<target>/claude`。

模型 API/OAuth credential 不会复制到远端。远端 child 仅连接 reverse-forwarded Unix socket，由本地 proxy 按当前 provider 和本地 credential precedence 注入认证；OpenAI/Anthropic API key、OAuth token、account ID、cookie、client certificate/key/passphrase、`ANTHROPIC_CUSTOM_HEADERS` 和本地 base URL 不会通过 SSH child environment 继承。代理会在本地应用自定义 header 与网络代理设置，并在转发前替换认证 header。

`--settings` 与 `--setting-sources` 始终由本地 launcher 读取，用于解析 `sshConfigs`、provider、upstream 和认证；原始路径、inline JSON 与 secret 不会进入远端 argv。`--model` 或本地 settings 解析出的 model 会显式转发给 remote child。tools、skills、plugins、hooks、MCP、文件索引、项目上下文和 transcript 则由远端 child 及其远端 settings 管理。

连接或 resume 时，本地 UI 会先从远端 canonical transcript 完成 history bootstrap，再接受新输入；消息 UUID、hidden/meta 消息、compact boundary 和 live echo 会按远端 identity 合并去重。正常退出时显示包含原始 target、远端 cwd 和远端 session ID 的完整 `claude ssh ... --resume ...` 命令。本地不保存第二份可 resume transcript；断线时会自动按退避间隔（`1s`、`3s`、`6s`）最多重连 3 次，也可通过 `/reconnect` 触发重连并回放历史记录（PR #1812）。

SSH PromptInput 的 `@` fuzzy/path 候选来自远端文件索引和目录扫描，不会读取本机 workspace。目录选择可以继续补全下一级；cold index 完成后会对仍有效的 query 有界刷新。包含空格、引号、反斜杠、美元符号、反引号或 Unicode 的路径会使用可逆 quoted mention，例如：

```text
@"docs/path with spaces/file.md"
```

SSH Remote 当前只支持 interactive TUI。`!command` 在远端 cwd 直接执行并将转义后的结果写入远端 transcript；远端 Agent progress、Bash 和未知 MCP tool card 可在本地显示，但 display-only fallback 不能在本地执行。permission allow/deny/cancel、`/yolo`、Shift+Tab、永久规则、additional workspace directory、Esc interrupt、正常退出和断线均经 capability-protected control channel 同步；启用 `planModeAvailable: true` 时也同步 `/plan`。workspace directory 的存在性由远端验证。
