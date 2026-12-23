# 自动模式（Auto mode）

<!-- lang: zh-Hans -->

> 英文名：`auto-mode` · 领域：权限与安全 · [返回功能索引](README.md)

## 这是什么

平时 Claude 每次要跑命令、改文件，都会停下来问你。自动模式把「问你」这一步交给一个**分类器**（另一次模型调用）：

- 它认为安全的操作（读文件、跑测试、`git log`）直接执行；
- 它认为有风险的操作（推送代码、删远程资源、外传数据）被拒绝，Claude 会收到「被拒」的结果并尝试换个做法；
- 你随时可以在 `/permissions` 里查看被拒的记录，手动放行。

适合长时间跑、你不想一直盯着的任务。代价是每次工具调用多一次分类器请求（略贵、略慢），而且分类器也会判断失误，官方建议只在隔离环境里使用。

行为对齐官方 2.1.303。

<details lang="en"><summary>English</summary>

> Name: `auto-mode` · Area: Permissions and security · [Back to index](README.md)

## What it is

Normally Claude stops and asks you before running a command or changing a file. Auto mode hands that question to a **classifier** (a separate model call):

- actions it judges safe (reading files, running tests, `git log`) run straight away;
- actions it judges risky (pushing code, deleting remote resources, sending data out) are denied, and Claude gets a "denied" result and tries another way;
- you can review denials in `/permissions` at any time and allow them by hand.

It suits long tasks you do not want to watch. The cost is one extra classifier request per tool call (a little more expensive and slower), and the classifier can be wrong, so the official guidance is to use it only in isolated environments.

Behaviour matches the official 2.1.303.

</details>
<details lang="zh-Hant"><summary>繁體中文</summary>

> 英文名：`auto-mode` · 領域：權限與安全 · [返回功能索引](README.md)

## 這是什麼

平時 Claude 每次要跑命令、改檔案，都會停下來問你。自動模式把「問你」這一步交給一個**分類器**（另一次模型呼叫）：

- 它認為安全的操作（讀檔案、跑測試、`git log`）直接執行；
- 它認為有風險的操作（推送程式碼、刪遠端資源、外傳資料）被拒絕，Claude 會收到「被拒」的結果並嘗試換個做法；
- 你隨時可以在 `/permissions` 裡檢視被拒的記錄，手動放行。

適合長時間跑、你不想一直盯著的任務。代價是每次工具呼叫多一次分類器請求（略貴、略慢），而且分類器也會判斷失誤，官方建議只在隔離環境裡使用。

行為對齊官方 2.1.303。

</details>

## 快速上手

**1. 切换到自动模式。** 在输入框按 `Shift+Tab` 循环切换模式，直到底部显示 `⏵⏵ auto mode on`。也可以启动时直接指定：`claude --permission-mode auto`。

**2. 正常下指令。** 下图中，`git log` 被分类器判为只读，直接执行；`git push` 被判为有风险，被拒绝，底部提示 `bash denied by auto mode · /permissions`：

![自动模式放行与拦截](images/auto-mode-run.png)

**3. 觉得拦错了，手动放行。** 输入 `/permissions`，第一个分页「Recently denied」列出最近被拒的操作。选中后按 `Enter` 放行，或按 `r` 放行并让 Claude 重试；按 `Esc` 关闭时生效：

![最近被拒列表](images/auto-mode-denied.png)

按 `r` 后关闭，Claude 会收到一句「Permission granted for: push. You may now retry this command if you would like.」，由它决定是否重跑。

## 加自己的规则

分类器的判断依据是一组用自然语言写的规则。内置规则已经覆盖常见情况，你可以用一句话补充自己的。

**1.** `/permissions` 里按 `→` 切到「Auto mode」分页，能看到当前规则；第 1 项是「Add auto mode rule…」：

![Auto mode 分页](images/auto-mode-rules.png)

**2.** 选「Add auto mode rule…」，先选规则类型：

![选择规则类型](images/auto-mode-kind.png)

| 类型 | 含义 |
| --- | --- |
| Soft allow | 符合描述的操作放行 |
| Soft deny | 符合描述的操作拦下，除非有 soft allow 规则或你明确要求 |
| Hard deny | 一律拦下，soft allow 也不能覆盖 |
| Environment | 告诉分类器这台机器 / 这个项目的背景，例如「origin 是公司内网仓库」 |

**3.** 用一句话写规则，开头加个简短标签更容易管理，按 `Enter` 保存：

![输入规则](images/auto-mode-add.png)

规则写进**用户设置** `~/.claude/settings.json`，`"$defaults"` 会自动加在最前面，表示保留内置规则：

```json
{
  "autoMode": {
    "soft_deny": [
      "$defaults",
      "Remotes: never push to any remote other than origin"
    ]
  }
}
```

如果去掉 `"$defaults"`，这一类内置规则就全部不用了，只剩你写的。

## 命令速查

| 命令 | 作用 |
| --- | --- |
| `Shift+Tab` | 循环切换权限模式（default → accept edits → auto → …） |
| `claude --permission-mode auto` | 以自动模式启动 |
| `/permissions` → Recently denied | 查看被拒操作；`Enter` 放行，`r` 放行并通知重试 |
| `/permissions` → Auto mode | 查看、新增、删除你的规则 |
| `/auto-mode-setup` | 内置 skill：和 Claude 对话生成规则，确认后写入用户设置 |
| `claude auto-mode config` | 打印实际生效的规则（JSON；你设置了的类别显示你的写法，其他显示内置值） |
| `claude auto-mode defaults` | 打印全部内置规则 |
| `claude auto-mode critique` | 让模型点评你写的规则 |
| `claude auto-mode reset` | 删除用户设置里的 `autoMode`，恢复内置规则 |

## 设置

| 配置项 | 写法 | 说明 |
| --- | --- | --- |
| `autoMode.allow` / `soft_deny` / `hard_deny` / `environment` | 字符串数组，首项 `"$defaults"` 保留内置规则 | 只从用户设置、`--settings`、托管设置读取；写在项目 `.claude/settings.json` 或本地设置里会被忽略并警告，防止仓库自己给自己放行 |
| `autoMode.classifyAllShell` | `true` / `false` | 所有 shell 命令都交给分类器，不再被本地 allow 规则直接放行 |
| `disableAutoMode` | `"disable"` | 禁用自动模式；会话中途加上会立刻退出，删掉后不用重启就能再进入 |
| `CLAUDE_CODE_AUTO_MODE_MODEL` | 模型名 | 指定分类器用的模型；分类器不支持的值会被忽略 |

## 进入自动模式时会发生什么

- **危险的 allow 规则暂时失效。** 像 `Bash(python3:*)`、`Bash(sudo:*)` 这种等于「任何代码都能跑」的放行规则，以及 `Terminal`、`Monitor` 的放行规则，会绕过分类器，所以进入自动模式时先搁置，离开时还原。
- **本地规则优先。** deny / ask 规则和受保护路径照常生效，剩下的才交给分类器。
- **分类器出错会重试。** 每个模型最多重试 4 次；分类器在 Sonnet 5 或 Opus 4.8 上用官方的两阶段 `<severity>` 格式，其他模型用 `<block>` 格式。
- **OpenAI API Key / 兼容网关与 Web/桌面端门禁（v2.1.301）：** `CLAUDE_CODE_USE_OPENAI=1` 下使用 `OPENAI_API_KEY` 或 OpenAI 兼容网关（`OPENAI_BASE_URL`）同样支持标准自动模式（包括 `--permission-mode auto` 与 `defaultMode: "auto"`）；分类器优先使用 `CLAUDE_CODE_AUTO_MODE_MODEL`，未设置时使用当前主模型，并在分类器不可用时保持 fail-closed（与 ChatGPT OAuth 专属的「Approve for me」区分）。`getModelInfos()` 显式输出 `supportsAutoMode`，Web 与桌面端在选中不支持自动模式的模型时会自动从菜单与 `Shift+Tab` 轮换中隐藏 `auto`。
- **子代理** 在自动模式下用 `SubagentHandback` 交回结果，见 [agents.md](agents.md)。
- **[Code Mode](code-mode.md)** 下，分类器在调用 `REPL` 时审一次整段脚本，脚本里的每次调用仍然逐次走权限判定。

## 已知差异

- `/permissions` 的 Auto mode 分页不能停用某条内置规则，也不能编辑 environment；要改只能直接编辑 settings.json。
- `/auto-mode-setup` 没有官方的非交互参数和自动侦察（recon）流程。

## 说明

画面来自实际运行，模型回复和分类器结果由测试用假 API 按脚本生成（假分类器拦下 `git push`）。
