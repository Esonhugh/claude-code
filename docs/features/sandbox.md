# Bash 沙箱

<!-- lang: zh-Hans -->

> 英文名：`sandbox` · 领域：权限与安全 · [返回功能索引](README.md)

## 这是什么

Claude 跑的每条 shell 命令，默认和你本人一样有完整权限：能改任何你能改的文件、能连任何网站、能读到你的环境变量。沙箱给这些命令套一层「隔离罩」（Linux 用 bubblewrap，macOS 用系统自带的 sandbox，Windows 用 binary 内置的 srt-win，第一次使用前运行 `claude sandbox install`）：

- **文件**：只能写当前项目目录和临时目录，写别处会得到 `Read-only file system`；
- **网络**：只能连你列出的域名，其他域名先弹窗问你；
- **凭据**：你指定的环境变量、文件在沙箱里读不到。

好处是可以放心让 Claude 自己跑命令：开启「auto-allow」后，沙箱里的命令不再一条条问你，因为它最多只能弄乱当前项目。

本 fork 的沙箱行为对齐官方 2.1.303（沙箱运行时同为 `@anthropic-ai/sandbox-runtime` 0.0.80）。

<details lang="en"><summary>English</summary>

> Name: `sandbox` · Area: Permissions and security · [Back to index](README.md)

## What it is

By default every shell command Claude runs has the same rights as you: it can change any file you can, reach any website, and read your environment variables. The sandbox puts these commands in an isolation layer (bubblewrap on Linux, the built-in sandbox on macOS, srt-win bundled in the binary on Windows; run `claude sandbox install` before first use):

- **Files**: writes are limited to the current project and temp directories; writing elsewhere gives `Read-only file system`.
- **Network**: only the domains you list are reachable; other domains prompt you first.
- **Credentials**: environment variables and files you name cannot be read inside the sandbox.

The benefit is that Claude can run commands on its own with less risk: with auto-allow on, sandboxed commands no longer ask one by one, because the worst they can do is mess up the current project.

This fork's sandbox matches the official 2.1.303 (the sandbox runtime is the same `@anthropic-ai/sandbox-runtime` 0.0.80).

</details>
<details lang="zh-Hant"><summary>繁體中文</summary>

> 英文名：`sandbox` · 領域：權限與安全 · [返回功能索引](README.md)

## 這是什麼

Claude 跑的每條 shell 命令，預設和你本人一樣有完整權限：能改任何你能改的檔案、能連任何網站、能讀到你的環境變數。沙箱給這些命令套一層「隔離罩」（Linux 用 bubblewrap，macOS 用系統自帶的 sandbox，Windows 用 binary 內建的 srt-win，第一次使用前執行 `claude sandbox install`）：

- **檔案**：只能寫當前專案目錄和臨時目錄，寫別處會得到 `Read-only file system`；
- **網路**：只能連你列出的域名，其他域名先彈窗問你；
- **憑據**：你指定的環境變數、檔案在沙箱裡讀不到。

好處是可以放心讓 Claude 自己跑命令：開啟「auto-allow」後，沙箱裡的命令不再一條條問你，因為它最多隻能弄亂當前專案。

本 fork 的沙箱行為對齊官方 2.1.303（沙箱執行時同為 `@anthropic-ai/sandbox-runtime` 0.0.80）。

</details>

## 快速上手

**0. 装依赖（Linux）。** 需要 `bubblewrap` 和 `socat`：

```sh
sudo apt install bubblewrap socat
```

**1. 打开沙箱。** 输入 `/sandbox`，第一页选模式：

![/sandbox 模式选择](images/sandbox-mode.png)

| 模式 | 效果 |
| --- | --- |
| Sandbox commands, with auto-allow | 命令在沙箱里跑，不再逐条确认；需要跳出沙箱的命令照常问你 |
| Sandbox commands, with regular permissions | 命令在沙箱里跑，但仍按平时的权限规则确认 |
| No Sandbox | 关闭 |

顶部的黄字是缺少的可选能力（这里是容器里没有 seccomp，无法拦截 unix socket），在 Dependencies 分页能看到详情。也可以直接写设置：

```json
{
  "sandbox": {
    "enabled": true,
    "autoAllowBashIfSandboxed": true,
    "network": { "allowedDomains": ["github.com"] },
    "credentials": { "envVars": [{ "name": "DEMO_TOKEN", "mode": "deny" }] }
  }
}
```

**2. 看它挡住了什么。** 下图用上面的设置：写项目里的 `notes.txt` 成功，写项目外的 `/opt/sbdemo/outside.txt` 被拒；外面设了 `DEMO_TOKEN=abc123`，沙箱里读到的是空值：

![文件写入被拦、环境变量被清空](images/sandbox-run.png)

**3. Claude 想跳出沙箱时会问你。** Claude 可以在命令上标记「不用沙箱」（`dangerouslyDisableSandbox`），这时标题变成 `Bash command (unsandboxed)`，即使开了 auto-allow 也要你点头：

![跳出沙箱的确认框](images/sandbox-unsandboxed.png)

**4. 连没登记的域名也会问你。** `curl https://example.com` 时，example.com 不在 `allowedDomains` 里，弹出 `Network request outside of sandbox`：

![网络请求确认](images/sandbox-network.png)

选 2 会把这个域名记下来，以后不再问；选 3 拒绝，命令收到 `CONNECT tunnel failed, response 403`。

**5. 你自己打的 `!` 命令不进沙箱。** 在输入框用 `!` 开头执行的命令和你自己的终端一样，不受沙箱限制，也不受 `allowUnsandboxedCommands: false` 影响。

## 常用设置

都写在 `sandbox` 下：

| 配置项 | 写法 | 说明 |
| --- | --- | --- |
| `enabled` | `true` / `false` | 开关 |
| `autoAllowBashIfSandboxed` | `true` / `false` | 沙箱里的命令不再逐条确认（`/sandbox` 第 1 种模式） |
| `allowUnsandboxedCommands` | `true`（默认）/ `false` | `false` 时忽略「不用沙箱」标记，所有命令都必须在沙箱里跑 |
| `failIfUnavailable` | `true` / `false` | 开了沙箱但起不来（缺依赖、平台不支持）时直接报错退出；默认只警告并不用沙箱继续 |
| `excludedCommands` | 命令数组 | 这些命令不进沙箱（例如 `docker`） |
| `filesystem.allowWrite` / `denyWrite` | 路径数组 | 额外允许 / 禁止写的位置；也会合并 `Edit(...)` 权限规则 |
| `filesystem.denyRead` / `allowRead` | 路径数组 | 禁止读的位置，以及其中重新放开的子路径 |
| `filesystem.disabled` | `true` | 不做文件隔离，只保留网络和 seccomp 隔离；项目设置里写无效 |
| `network.allowedDomains` | 域名数组，支持 `*.example.com` | 允许直连的域名 |
| `network.deniedDomains` | 域名数组 | 永远拒绝，即使也写在 `allowedDomains` 里；所有来源的设置都会合并 |
| `network.strictAllowlist` | `true` | 不在允许列表的域名直接拒绝，不弹窗 |
| `network.allowLocalPorts` | 端口数组（macOS） | 允许 macOS 沙箱内命令连接指定的 `localhost:<port>` 端口白名单（`2.1.352`） |
| `allowNewRepositories` | `true` / `false`（macOS） | 开启后允许 macOS 沙箱内命令在项目目录内执行 `git clone` 或 `git init` 创建新仓库 |
| `allowManagedExcludedCommandsOnly` | `true`（托管设置） | 仅允许托管设置中的 `excludedCommands` 生效，忽略其他来源 |
| `credentials.preset` | `"default"` / `"standard"` / `"none"` | 凭据保护预设：默认遮蔽本地 SSH / 云凭据（如 `~/.ssh`、`~/.aws`、`~/.okta`），Linux 沙箱写入被遮蔽目录时明确报错而非静默丢弃；`"standard"` 为 `v2.1.302` 起兼容别名，设为 `"none"` 或经 `allowRead` 可按需放开 |
| `credentials.envVars` | `[{ "name": "X", "mode": "deny" \| "mask" }]` | `deny`：沙箱里没有这个变量；`mask`：沙箱里是占位符，代理在发出请求时换回真值 |
| `credentials.files` | `[{ "path": "~/.aws", "mode": "deny" \| "mask" }]` | 同上，作用于文件或目录；macOS 上 `mask` 等同 `deny` |
| `allowNestedUserNamespaces` | `true` / `false`（默认） | 仅 Linux / WSL：允许沙箱里的命令自己建 user namespace，Chromium / Electron 的沙箱、嵌套 bubblewrap、`unshare` 需要它；**会移除代码执行隔离**，见下文 |

`mask`、`network.tlsTerminate`、`credentials.awsPairs`、`sigv4` 属于实验功能，需要沙箱代理解开 HTTPS 才能替换请求里的值，一般用不到。

**`v2.1.302` 兼容说明**：`v2.1.302`（`dev`）起兼容官方 `2.1.358`（TS Agent SDK `0.3.358` / Python `0.2.205`）的沙箱配置写法：`limits`（`"all"` / `"network"`，`"network"` 等价关闭文件隔离）、`filesystem.allow` / `filesystem.deny`（支持 `access: "write"`）/ `filesystem.ask` 以及 `network.allow` / `network.deny` / `network.ask` / `network.covers`，启动时自动归一化为现有 `allowWrite`、`denyRead`/`denyWrite`、`allowedDomains`/`deniedDomains`。

## `allowNestedUserNamespaces`：允许嵌套 user namespace

默认沙箱拒绝命令创建 user namespace，所以 Chromium、Electron、嵌套 bubblewrap、`unshare` 在沙箱里会失败。设成 `true` 后这些命令能运行（同官方 2.1.329，由 sandbox-runtime 0.0.80 实现，不再加 `bwrap --disable-userns`，seccomp 也不再拒绝 `unshare` / `clone(CLONE_NEWUSER)`）：

```json
{ "sandbox": { "allowNestedUserNamespaces": true } }
```

代价是沙箱里的命令可以在自己的 user namespace 里卸掉 bubblewrap 的挂载。在它能写的任何目录里，`filesystem.denyWrite`、`filesystem.denyRead`、`credentials.files` 和下文「总是被保护的位置」都不再可靠，它可以植入之后在沙箱外运行的代码；开着 `autoAllowBashIfSandboxed` 时，这条命令也不需要你确认。网络隔离不受影响。只在确实需要运行这类程序时打开。

- 只认 user 设置、`--settings` 和托管设置；项目的 `.claude/settings.json`、`.claude/settings.local.json` 写 `true` 被忽略，写 `false` 仍然生效。
- 所有来源合并后的值是 `false`（例如项目设置写了 `false`）时为 `false`；否则依次看托管设置、`--settings`、user 设置，取第一个写了这个键的值。
- 只影响 Linux / WSL，macOS、Windows 不读这个设置。

## 仓库里的设置不能放松沙箱

项目目录里的 `.claude/settings.json` 是仓库作者写的，可能不可信，所以有些「放松」只认用户设置、`--settings` 或托管设置（managed）：

- `credentials` 的 `mask` 项、`strictAllowlist`、`tlsTerminate`、`filesystem.disabled`、`ripgrep`、`allowNestedUserNamespaces: true` 写在项目设置里无效；项目里的 `deny` 项照常生效。
- 项目里加的域名不会扩大 `strictAllowlist`。
- 托管设置或 `--settings` 写了 `allowUnsandboxedCommands: false` 时，项目的 `excludedCommands` 被忽略，项目的 `allowRead` 也不能重新放开受信设置里 `denyRead` 的路径。
- 托管设置开了 `allowManagedReadPathsOnly` / `allowManagedDomainsOnly` 后，其他来源的 `allowRead` / `allowedDomains` 不生效；`/status` 和 `/doctor` 会逐条列出被忽略的项，例如 `sandbox.network.allowedDomains is ignored — managed settings set allowManagedDomainsOnly ...`。
- `bwrapPath`、`socatPath`（自定义 bubblewrap / socat 路径）只能写在托管设置里。
- `--setting-sources` 排除的来源，其沙箱设置同样不生效。

## 沙箱里总是被保护的位置

不管怎么配置，下列位置在沙箱里都不能写：各级 `settings.json` / `settings.local.json`、托管设置、项目的 `.claude/skills`、`--plugin-dir` 指定的插件目录（这些内容会在沙箱外执行）。仓库的 `.git/hooks` 和 `.git/config` 只读；在 git worktree 里，只开放主仓库 `.git` 的写权限。

沙箱里的 `TMPDIR` 是 `/tmp/claude-<uid>`，每个用户各自一份。

## 和其他功能的关系

- [Terminal 工具](terminal-tool.md) 新开的终端也在沙箱里跑（规则同 Bash，包括 `excludedCommands` 与 `dangerouslyDisableSandbox`），但不享受 auto-allow，按平时的权限规则确认。
- [Monitor 工具](monitor-tool.md) 的命令在沙箱里跑；开启 `sandbox.autoAllowBashIfSandboxed` 后，沙箱内 `Monitor` 复用 `Bash` 权限规则自动放行而不再逐次弹窗（`2.1.349`）。沙箱内 Node `fetch`/`https` 无法直连已放行域名时会提示使用 `NODE_USE_ENV_PROXY=1`，且在 auto-allow 下自动放行该环境变量（`2.1.352`）。
- [自动模式](auto-mode.md) 下，auto-allow 的命令仍然先经过 deny / ask 规则。
- 完整权限规则见 [permissions.md](permissions.md)。

## 已知差异

- 本容器里官方 2.1.303 的网络代理桥无法工作，网络部分只验证了本 fork 自身的行为。
- 官方在 auto-allow 下对 `python3 -c "..."` 仍会询问，本 fork 直接放行。

## 说明

画面来自实际运行（Linux，bubblewrap 0.9，110×36），模型回复由测试用假 API 按脚本生成。
