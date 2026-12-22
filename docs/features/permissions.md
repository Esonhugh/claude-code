# 权限规则、权限模式与 Safe mode

<!-- lang: zh-Hans -->

> 英文名：`permissions` · 领域：权限与安全 · [返回功能索引](README.md)

## 这是什么

Claude 每次要改文件、跑命令、访问网络之前，都会判断要不要先问你。决定这件事的有三样东西：

1. **权限规则**：你提前写好的「这类操作直接允许 / 总是先问 / 一律禁止」。
2. **权限模式**：整体的松紧程度，例如「改文件不用问」或「先只做计划」。按 `Shift+Tab` 切换。
3. **安全底线**：改 `.git/`、`.claude/`、shell 配置这类敏感位置，不论规则和模式怎么设，都会先问（bypass 模式除外，见下文）。

自动模式（让分类器替你判断）见 [auto-mode.md](auto-mode.md)。

<details lang="en"><summary>English</summary>

> Name: `permissions` · Area: Permissions and security · [Back to index](README.md)

## What it is

Before Claude changes a file, runs a command or goes on the network, it decides whether to ask you first. Three things decide that:

1. **Permission rules**: your own "always allow / always ask / always deny" for kinds of actions.
2. **Permission mode**: how strict things are overall, such as "edit files without asking" or "plan only". Switch with `Shift+Tab`.
3. **Safety floor**: changes to sensitive places such as `.git/`, `.claude/` and shell config always ask first, whatever the rules and mode say (except in bypass mode, see below).

For auto mode, where a classifier decides for you, see [auto-mode.md](auto-mode.md).

</details>
<details lang="zh-Hant"><summary>繁體中文</summary>

> 英文名：`permissions` · 領域：權限與安全 · [返回功能索引](README.md)

## 這是什麼

Claude 每次要改檔案、跑命令、訪問網路之前，都會判斷要不要先問你。決定這件事的有三樣東西：

1. **權限規則**：你提前寫好的「這類操作直接允許 / 總是先問 / 一律禁止」。
2. **權限模式**：整體的鬆緊程度，例如「改檔案不用問」或「先只做計劃」。按 `Shift+Tab` 切換。
3. **安全底線**：改 `.git/`、`.claude/`、shell 配置這類敏感位置，不論規則和模式怎麼設，都會先問（bypass 模式除外，見下文）。

自動模式（讓分類器替你判斷）見 [auto-mode.md](auto-mode.md)。

</details>

## 第一次遇到：权限确认框

没有规则覆盖的操作会弹出确认框，并显示要改的内容：

![权限确认框](images/permissions-prompt.png)

| 选项 | 效果 |
| --- | --- |
| 1. Yes | 只允许这一次 |
| 2. Yes, allow all edits during this session | 本次会话里改文件都不再问（等于切到 accept edits 模式，也可以按 `Shift+Tab`） |
| 3. No | 拒绝；Claude 会收到 `User rejected ...` 并换个做法 |

`Tab` 可以在拒绝时补一句说明（例如「别改这个文件，改 docs/ 下面的」），`Esc` 取消。

## 用规则提前决定

在 settings.json 里写 `permissions`。下面是本页演示用的配置：

```json
{
  "permissions": {
    "allow": ["Edit(src/**)", "Read"],
    "ask": ["Bash(git push:*)"],
    "deny": ["Bash(rm:*)"]
  }
}
```

效果：改 `src/` 下的文件直接执行；改 `README.md` 不在 allow 范围里，照常询问（上一张图）；`rm` 命令被直接拒绝，模型收到错误后自行处理：

```text
● Update(src/a.ts)
  ⎿  Added 1 line, removed 1 line
      1 -export const a = 1
      1 +export const a = 2

● Bash(rm -rf build)
  ⎿  Error: Permission to use Bash with command rm -rf build has been denied.
```

三种规则的优先级是 **deny > ask > allow**。

### 规则怎么写

| 写法 | 匹配 |
| --- | --- |
| `Read`、`WebFetch` | 整个工具 |
| `Bash(git push:*)` | 以 `git push` 开头的命令 |
| `Edit(src/**)` | 当前目录下 `src/` 里的任何文件 |
| `Agent(model:opus)` | 按工具参数匹配：用 opus 模型的子 Agent |
| `WebFetch(domain:*.example.com)` | 指定域名，支持 `*.example.com`、`api-*.example.com`、`domain:*` |
| `mcp__github` / `mcp__github__*` | 某个 MCP server 的全部工具（server 名里有 `__` 时用后一种） |
| `mcp__github__get_*` | MCP 工具名通配 |
| `mcp__github__create_pull_request(repo:acme*)` | MCP 工具单参数级通配，**只能用在 deny / ask**（`2.1.352`） |
| `Web*` | 工具名通配，**只能用在 deny / ask** |

几条容易踩的细节：

- Bash 的 deny / ask 规则会「看穿」包装：`sudo rm`、`env X=1 rm`、`nohup rm`、`exec rm` 都按 `rm` 匹配；deny 和 ask 规则还会匹配 `/bin/rm` 这类带路径的命令，以及包在 `$(…)`、反引号、`( )`、`{ }`、`<( )` 里的命令。
- Bash 的 allow 规则匹配前也会剥掉 `command`、`command -p` 和 `noglob`；`[ … ]`、`[[ … ]]` 当作只读的 `test`，`cd .` 不算换目录。所以有 `Bash(touch:*)` 时，`command touch f`、`[ -f x ] || touch f`、`cd . && touch f` 直接执行，`cd sub && touch f` 仍会询问（同官方）。
- `Bash(rm *)`、`Bash(sed *)` 等 allow 规则不会自动放行经由 `xargs` 间接执行的命令（改为询问或在 `-p` / `dontAsk` 下拒绝并引导直接执行目标程序）。
- 有语法错误的命令（以 `&&`、`||` 结尾，或双引号没闭合）即使匹配 allow 规则也会询问，同官方。
- 只读命令按解析后的词判断：`cat 'a|b'`、`ls "a&b"`、`find . -name 'a;b'`、`[ -f "a;b" ]` 这类引号或转义里的 shell 字符不会触发询问，同官方。
- 不带根的 Read/Edit deny 规则（如 `./secret/**`、`.env`）在命令里 `cd` 之后仍按启动目录匹配；`cp` / `mv` 的来源按读取检查，deny 规则也检查符号链接指向的真实路径。bypass 和 Bash allow 规则都不会绕过这些 deny。
- deny 规则写的是符号链接本身时也生效：`Read(./.env)` 而 `.env` 链接到项目外的文件时，`cat .env`、`tac .env`、`cat < .env` 都被拒绝，bypass 下也一样。Windows 上的 PowerShell 工具相同（`Get-Content`、`gc`、`cat`，以及带反引号、只能猜测的路径）。allow 规则仍只按链接指向的真实路径匹配。
- 没有规则时哪些 Bash 命令直接执行，也和官方 2.1.322 一致：`[[ a && b ]]` 当作一个测试；只含数字的 `$((…))` 先算出来，所以 `echo $((1+2))` 直接执行；只读命令可以带安全的环境变量前缀（如 `CI=1`、`COLUMNS=80`）或 `command` / `builtin` / `timeout N`。会询问的情况：本来会放行的命令放到后台（`&`）、写入路径里有命令替换或未知变量、`< 文件` 读工作目录外的文件、accept edits 下包在 wrapper 里或带选项的 `touch`。
- Read 的 deny 规则也挡住对同一路径的 Write / Edit：`Read(**/.env)` 时不能新建或改写 `.env`。
- `Bash(find:*)` 不会放行带 `-exec`、`-execdir`、`-ok`、`-delete` 的 find。
- 超过 10000 字符、或以悬空的 `&&` / `||` / `|` 结尾的命令一律询问；超长命令中位于双引号或 heredoc（如长 commit message）里的普通文本不再误触发 `deny`/`ask` 关键词拦截。
- 工作目录外的写入、带 `cd` 的复合写入命令、带参数的 `cp` / `mv` 仍会询问。
- `WebFetch(domain:...)` 规则优先于内置的预批准域名；托管设置开启 `permissions.webFetchAllowRulesSkipAsk: true` 后，显式 allow 的站点可跳过全局 `WebFetch` ask 规则直接放行（覆盖子 Agent）。

### 在界面里管理规则：`/permissions`

不想手改 JSON 时用 `/permissions`。`←/→` 切换分页：最近被拒绝的、Allow、Ask、Deny、自动模式规则、工作区目录：

![/permissions 界面](images/permissions-dialog.png)

选 `Add a new rule…`，输入规则后选择保存位置：

```text
  Add deny permission rule

    WebFetch(domain:*.internal.example.com)

  Where should this rule be saved?
  ❯ 1. Project settings (local)  Saved in .claude/settings.local.json
    2. Project settings          Checked in at .claude/settings.json
    3. User settings             Saved in at ~/.claude/settings.json
```

## 权限模式

按 `Shift+Tab` 在模式之间切换，当前模式显示在提示框下方：

```text
  ⏵⏵ accept edits on (shift+tab to cycle)
```

```text
  ⏵⏵ auto mode on (shift+tab to cycle)
```

| 模式 | 启动参数 `--permission-mode` | 行为 |
| --- | --- | --- |
| Manual（默认） | `manual`（即 `default`） | 按规则来，没规则就问 |
| Accept edits | `acceptEdits` | 改文件不再问；在工作目录内的 `mkdir`、`touch`、`rm`、`rmdir`、`mv`、`cp`、`sed` 命令也不再问（同官方），其余命令照常问 |
| Plan | `plan` | 只读、只出计划，不动文件；需要先开启 `planModeAvailable` |
| Auto | `auto` | 由分类器判断是否需要问，见 [auto-mode.md](auto-mode.md) |
| Don't ask | `dontAsk` | 没有规则放行的操作直接拒绝，不弹框 |
| Bypass | `bypassPermissions` | 都不问（灾难性删除如 `rm -rf /`、删主目录仍会问）；只建议在隔离环境用 |

- 默认的 `Shift+Tab` 轮替是 Manual → Accept edits → Auto → Manual。Plan 默认不在轮替里，打开 `"planModeAvailable": true` 后才出现（`/plan`、`EnterPlanMode` 也受它控制）：

```text
  ⏸ plan mode on (shift+tab to cycle)
```

- Bypass 只有在你同意过警告、或用启动参数开启后才会出现在轮替里；`/yolo` 是切到 bypass 的快捷命令。被组织策略禁用时会提示 `Bypass permissions mode was not enabled` 并保持原模式。
- 模式会记在对话里，`--resume` / `--continue` 回来时恢复上次的模式（命令行显式指定的优先）。

## 安全底线：受保护的路径

写入下面这些位置时，即使在 Accept edits 模式、即使有 allow 规则，也会先问：

- `.git/`、`.claude/`
- shell 配置文件
- 构建工具配置：`.npmrc`、`bunfig.toml`、`.husky`、`.cargo` 等

确认框里会注明原因：

![受保护路径仍会询问](images/permissions-protected.png)

读取 UNC 网络路径（`//host/share`、`\\host\share`）也总是要人工确认。Bypass 模式下受保护路径不再询问，但灾难性删除仍要确认。

## 项目设置不能做的事

为了防止仓库里的配置「偷偷放权」，项目级 `.claude/settings.json` 和 `.claude/settings.local.json`：

- 把 `defaultMode` 设成 `bypassPermissions` 或 `auto` 会被忽略；
- `env` 里不能设置 `CLAUDE_CONFIG_DIR`、`HOME`、`TMPDIR`，不能打开 Anthropic 遥测或改写 OTel 导出目标；
- 被 git 跟踪的 `.claude/settings.local.json`，在你没有明确信任这个工作区之前，其中的 allow 规则不生效。

组织托管设置开启 `allowManagedPermissionRulesOnly` 后，skill 和命令里声明的 `allowed-tools` 不再自动放行。

## 未信任的文件夹

第一次在某个文件夹启动时，Claude Code 先问你是否信任它。信任框的第一项是 `No, exit`，光标默认停在这里（同官方 2.1.329）；文件夹里有 `.mcp.json` 时，`Security guide` 上方多一行 `Trusting this folder loads .mcp.json here or above (MCP servers).`。直接按 Enter 会退出，退出码为 1，并提示：

```text
Claude Code didn't start because this folder isn't trusted.
Run claude again and choose Yes, or run it in another folder.
```

`claude -p`、Agent SDK、`claude mcp list` 等不显示信任框的入口，也按这个文件夹是否信任过来判断。没信任过时：

- `.claude/settings.local.json` 里的 `enableAllProjectMcpServers`、`enabledMcpjsonServers` 不生效，不论它是否被 git 跟踪；`claude mcp list` 把这些服务器显示为 ``⏸ Pending approval (run `claude` to approve)``，也不会启动它们。
- 项目和本地设置里的 `extraKnownMarketplaces` 不生效，其中声明的插件不会被安装或载入；`--add-dir` 目录里的声明同样跳过。user、`--settings`、托管设置里的声明，以及你自己用 `claude plugin marketplace add` 加的 marketplace 不受影响。
- 项目和本地 agent 定义里的 hook 不注册，见 [hooks.md](hooks.md#未信任的文件夹)。

在主目录下运行时，`.claude/settings.json` 就是你自己的用户设置，不需要信任。

## 只让文件工具写工作目录：`blockWritesOutsideWorkingDirectories`

```json
{ "permissions": { "blockWritesOutsideWorkingDirectories": true } }
```

开启后，Write、Edit、NotebookEdit 写工作目录以外的路径一律拒绝，任何权限模式（包括 Bypass）和 allow 规则都不能解除；模型收到：

```text
<path> is outside <cwd>; the permissions.blockWritesOutsideWorkingDirectories setting blocks writes outside the working directories. Ask the user to add the directory with /add-dir, or to remove that setting.
```

- 任一设置来源（user、project、local、`--settings`、托管）为 `true` 即生效。
- `/add-dir`、`--add-dir`、`permissions.additionalDirectories` 加入的目录仍可写。
- 开启期间不能写 Claude Code 的 settings 文件（它能解除这个限制）。
- 只限制文件工具，Bash 等 shell 命令不受影响。

## 排查坏配置：Safe mode

`claude --safe-mode`（或 `CLAUDE_CODE_SAFE_MODE=1`）启动一个「干净」的会话：不加载 CLAUDE.md、插件、MCP、非托管 hooks、自定义 agents / skills 等定制，组织托管的设置仍然生效。怀疑是某个配置把 Claude 搞坏了时，先用它确认问题是否消失。

## 非交互模式

`claude -p` 没有界面可以弹确认框。加 `--permission-prompts none` 时，所有需要确认的操作直接拒绝，模型收到：

```text
Permission for this tool use was denied. It requires approval, and this session has no approval surface — nobody can answer a permission prompt here — so it was denied automatically. ...
```

默认 `--permission-prompts host` 则交给 SDK 的宿主程序决定。

## 任何会话都不等人确认：`denyInsteadOfPrompting`

```json
{ "permissions": { "denyInsteadOfPrompting": true } }
```

把 `--permission-prompts none` 的行为用到所有会话（交互会话、子代理、agent team 成员）：本来要弹确认框的调用立即拒绝，模型收到上面那句话后继续这一轮。

- 只会拒绝：allow 规则、权限模式（如 Accept edits）、自动模式分类器和 PermissionRequest hook 先决定。
- PreToolUse hook 返回 `ask` 时同样直接拒绝，拒绝说明末尾带上 hook 给的原因（`What required approval: <原因>`）；hook 返回 `allow` 照常放行。
- 只从 user 设置、`--settings` 和托管设置读取；项目级和本地设置里写了会被忽略。
- 开启后不向模型提供 AskUserQuestion 和 Plan 模式工具（EnterPlanMode / ExitPlanMode）。
- 尚未实现官方的另外三项：连续拒绝后结束这一轮、取消 MCP elicitation、沙箱网络询问直接拒绝。

## 已知问题

- 旧文档写 Plan 模式下有 allow 规则时模型会直接收到 `Cannot call <tool> while in plan mode.`；实测交互模式是弹出确认框（写入都没有执行），官方 2.1.303 同样弹框。

## 说明

画面来自实际运行，模型回复由测试用假 API 按脚本生成。
