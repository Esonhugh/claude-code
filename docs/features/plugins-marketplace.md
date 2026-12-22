# 插件与 Marketplace

<!-- lang: zh-Hans -->

> 英文名：`plugins-marketplace` · 领域：插件与扩展 · [返回功能索引](README.md)

## 这是什么

**插件**是一个打包好的扩展：里面可以有斜杠命令、[skill](skills.md)、[子代理](agents.md)、[hook](hooks.md)、[MCP server](mcp.md)、LSP 等，装一个插件就一次性拿到一整套能力。

**Marketplace（插件市场）**是插件的目录。它可以是一个 GitHub 仓库，也可以是本地文件夹。团队把常用插件放进自己的 marketplace，成员加一次就能浏览和安装。

本 fork 启动时会自动登记 `Esonhugh-Marketplace`（底部提示 `✓ Esonhugh-Marketplace installed`），官方插件名称照常兼容。本仓库不连接 Anthropic 第一方在线插件目录服务，因此有意不内置官方的 `anthropic-plugin-directory`（`Built in (Anthropic Directory)`），未配置外部 marketplace 时 `claude plugin marketplace list` 直接输出 `No marketplaces configured`（#1674）。

<details lang="en"><summary>English</summary>

> Name: `plugins-marketplace` · Area: Plugins and extensions · [Back to index](README.md)

## What it is

A **plugin** is a packaged extension that can hold slash commands, [skills](skills.md), [subagents](agents.md), [hooks](hooks.md), [MCP servers](mcp.md), LSP servers and more, so installing one plugin gives you a whole set of capabilities at once.

A **marketplace** is a catalogue of plugins. It can be a GitHub repo or a local folder. A team puts the plugins it uses into its own marketplace, and members add it once to browse and install.

At startup this fork registers `Esonhugh-Marketplace` automatically (the footer shows `✓ Esonhugh-Marketplace installed`); official plugin names work as usual. Because this fork does not connect to Anthropic's first-party hosted plugin directory service, it intentionally omits the built-in `anthropic-plugin-directory` (`Built in (Anthropic Directory)`), so `claude plugin marketplace list` prints `No marketplaces configured` when no external marketplaces are configured (#1674).

</details>
<details lang="zh-Hant"><summary>繁體中文</summary>

> 英文名：`plugins-marketplace` · 領域：插件與擴充 · [返回功能索引](README.md)

## 這是什麼

**插件**是一個打包好的擴充：裡面可以有斜槓命令、[skill](skills.md)、[子代理](agents.md)、[hook](hooks.md)、[MCP server](mcp.md)、LSP 等，裝一個插件就一次性拿到一整套能力。

**Marketplace（插件市場）**是插件的目錄。它可以是一個 GitHub 倉庫，也可以是本地資料夾。團隊把常用插件放進自己的 marketplace，成員加一次就能瀏覽和安裝。

本 fork 啟動時會自動登記 `Esonhugh-Marketplace`（底部提示 `✓ Esonhugh-Marketplace installed`），官方插件名稱照常相容。本倉庫不連接 Anthropic 第一方線上插件目錄服務，因此有意不內建官方的 `anthropic-plugin-directory`（`Built in (Anthropic Directory)`），未配置外部 marketplace 時 `claude plugin marketplace list` 直接輸出 `No marketplaces configured`（#1674）。

</details>

## 快速上手：建一个团队 marketplace 并安装插件

**1. 准备 marketplace 目录。** 最小结构是一个清单加一个插件：

```text
team-tools/
├── .claude-plugin/marketplace.json
└── standup/
    ├── .claude-plugin/plugin.json
    └── commands/standup.md
```

```json
// team-tools/.claude-plugin/marketplace.json
{
  "name": "team-tools",
  "owner": { "name": "Platform Team" },
  "plugins": [
    { "name": "standup", "source": "./standup", "description": "Write a daily standup from today's git log" }
  ]
}
```

`commands/standup.md` 就是一个普通的斜杠命令文件（frontmatter 写 `description`，正文写提示词）。

**2. 添加 marketplace。** 本地路径或 `owner/repo` 都可以：

```text
/plugin marketplace add ./team-tools
```

![添加 marketplace](images/plugins-marketplace-add.png)

**3. 浏览并搜索。** 输入 `/plugin`，在 Discover 分页直接打字搜索：

![Discover 搜索](images/plugins-marketplace-discover.png)

**4. 选中后按 `Enter` 看详情，选择安装范围：**

![安装范围](images/plugins-marketplace-details.png)

| 范围 | 写到哪里 | 适合 |
| --- | --- | --- |
| user | `~/.claude/settings.json` | 只有你自己、所有项目都用 |
| project | 项目 `.claude/settings.json`（提交进仓库） | 整个团队都用 |
| local | 项目 `.claude/settings.local.json` | 只有你、只在这个仓库用 |

**5. 立即生效。** 在 `/plugin` 里安装、启用 / 停用、卸载、改设置或增删 marketplace 之后，关闭菜单时会自动执行 `/reload-plugins`，不用重启；菜单里什么都没改就关闭则不 reload。Claude 正在回复时关闭菜单，`/reload-plugins` 会排队到这次回复结束再执行，并提示 `Plugin changes apply when the current response finishes (/reload-plugins is queued).`。用命令行 `claude plugin install` 装的插件，在已打开的会话里手动运行一次 `/reload-plugins`。它会报告重新加载了多少命令、skill、agent、hook 和 MCP / LSP，新命令马上能用：

![reload 后可用](images/plugins-marketplace-reload.png)

## 管理已安装的插件

`/plugin` 里用 `←` `→` 切换分页：

- **Installed**：按 user / project / local / favorite / 内置分组，`Space` 启用或停用，`Enter` 看详情（可以「Add to favorites」收藏，收藏的插件单独置顶成一组）。切换不会马上生效，底部提示 `Changes apply when you close this menu`：

![Installed](images/plugins-marketplace-installed.png)

- **Marketplaces**：查看已添加的市场，`u` 立即更新，`r` 删除：

![Marketplaces](images/plugins-marketplace-markets.png)

- **Errors**：加载失败的插件和原因。对某条插件错误按 `Enter` 会先问 `Uninstall <name>?`（`Uninstalling this plugin clears its error.`），选项是 `Yes, uninstall` 和 `No, cancel`，默认停在 No，按 `Esc` 也是取消。

`/reload-plugins` 加载失败时会回滚到上一次能用的状态，不会让已有插件全部失效。已安装的插件使用本地缓存，reload 不会重新下载。

## 内置插件

和官方 2.1.332 一样，下面这些插件随 Claude Code 发布，不需要安装，`claude plugin list` 在已安装插件之后单独列出 `Built-in plugins:`（JSON 中 `version` 为 `unknown`、`scope` 为 `user`）：

| 插件 | 作用 |
| --- | --- |
| `cc-plugin-agents-md@builtin` | 把 `AGENTS.md` 作为项目说明加载。选项 `instructionFiles`：默认 `claude-md-or-agents-md`，只在项目没有 `CLAUDE.md` 时加载 `AGENTS.md`；`claude-md-and-agents-md` 两者都加载（`AGENTS.md` 在后）；`claude-md` 不加载 `AGENTS.md`；`managed-only` 不加载项目说明。停用这个插件也就不再加载 `AGENTS.md`。 |
| `cc-plugin-plugin-authoring@builtin` | 提供 `plugin-authoring` skill，指导编写、类型检查和调试 Mod。 |
| `cc-plugin-diff@builtin` | 官方 diff 面板；只在可绘制面板的会话中出现。 |

- 用 `claude plugin enable|disable <id>` 启停，写入 user settings 的 `enabledPlugins`；`claude plugin configure cc-plugin-agents-md@builtin` 查看或设置选项。内置插件不能 `uninstall` 或 `update`。
- 旧 id `agents-md@builtin`、`diff@builtin`、`plugin-authoring@builtin` 仍可用于 `enable`、`disable`、`details`，写入时改成新 id 并删掉该插件的旧键。启动时会把 user settings 里的旧键迁到新 id，已有新 id 的值不会被覆盖。
- 官方的 `cc-plugin-telemetry@builtin`（向 Anthropic 发送插件分析数据）和 `cc-plugin-privacy@builtin` 不随本版本发布：不出现在列表中，settings 里的这两个键被忽略，`enable`/`disable` 它们会报 `is not a built-in plugin` 并以退出码 1 结束，不写设置。Privacy Mode 仍由内建逻辑执行。
- 旧版本留下的内置 Mod 缓存（系统缓存目录下的 `claude-cli/builtin-mods/<sha>`，如 Linux 的 `~/.cache/claude-cli`、macOS 的 `~/Library/Caches/claude-cli`）在超过 `cleanupPeriodDays` 未被使用后，由后台清理删除。

## 插件依赖

插件可以在 `plugin.json` 里声明它依赖的其他插件。只写名字时按声明方自己的 marketplace 查找，也可以写成 `名字@marketplace`：

```json
// child/.claude-plugin/plugin.json
{ "name": "child", "version": "1.0.0", "dependencies": ["base"] }
```

- **安装**：`claude plugin install child@mk` 会沿 `dependencies` 逐层把依赖一起装上并启用，成功信息末尾列出依赖名（最多列 5 个），例如 `(+ 1 dependency: base)`。marketplace 条目里写的依赖和 `plugin.json` 里写的都会读。找不到的依赖不会让安装失败，只在成功信息后附一条警告；其他 marketplace 的插件要在根 marketplace 的 `allowCrossMarketplaceDependenciesOn` 里列出才会自动装。作为依赖装进来的插件在 `installed_plugins.json` 里记为 `auto: true`，之后再用名字单独安装它，就改回手动安装。
- **重复安装**：插件在该范围已启用、安装记录和文件都在时，`claude plugin install` 不重新安装，也不改写记录，输出 `Plugin "child@mk" is already installed (scope: user)`；原本作为依赖自动装上的，后面加 ` — marked as manually installed`。直接从本地目录 marketplace 读取的插件再附一句 ` — it loads in place from <目录>, so edits there take effect at the next session start or /reload-plugins`；目录里 `plugin.json` 的版本和记录不同时，还会给出更新记录版本的 `claude plugin update` 命令。缺少的依赖这时会补装，输出末尾同样列出 `(+ 1 dependency: base)`；补装不上的写成 ` — 1 dependency still unresolved: nope@mk.`，依赖所属的 marketplace 还没添加时再问 `Is the "<市场>" marketplace added?`。加载时每个插件只报出第一个缺失的依赖，所以一次只补装一个；还缺别的依赖时，再运行一次 `claude plugin install`，官方 2.1.329 也是这样。依赖已经安装但被停用时，按首次安装的流程重装一遍，依赖会重新启用。
- **停用**：还有已启用的插件依赖它时，`claude plugin disable base@mk` 会拒绝并退出码为 1，设置不变：`base is still required by child. Disable that plugin first, or disable everything together: claude plugin disable child@mk && claude plugin disable base@mk`。`/plugin` 的 Installed 页同样拒绝。`disable --all` 不受影响。
- **启用**：`claude plugin enable child@mk` 会连带启用已安装但被停用的依赖，输出 `(also enabled 1 dependency: base)`；依赖没有安装时启用失败。
- **卸载与清理**：卸载后如果有自动安装的依赖不再被需要，会提示 ``1 auto-installed dependency no longer needed: lone. Run `claude plugin prune` to remove.``。`claude plugin prune`（别名 `autoremove`）列出并移除这些插件；`claude plugin uninstall <插件> --prune` 在卸载时一起清理。
- **补装**：插件加载时发现依赖缺失（比如 base 被卸载而 child 仍启用），`/reload-plugins` 会把依赖装回声明方启用的那个范围，再重载一次，结果里显示 `(+ 1 dependency: base) resolved`。

`claude plugin prune` 需要确认：终端里会列出要删的插件并问 `Remove? [y/N]`；输入或输出被管道、重定向时不会询问，要加 `-y`。`--dry-run` 只列出不删除，`-s user|project|local` 选范围（默认 user）。`uninstall --prune` 在非交互环境下同样要加 `-y`。

## 命令行：查看、配置和发布插件

**看一个插件里有什么、占多少上下文：`claude plugin details <名字>`。** 名字写 `name` 或 `name@marketplace` 都行（不分大小写），已停用的插件也能查。输出插件的显示名、版本、描述、来源，列出 Skills、Agents、Hooks、MCP servers、LSP servers，再估算每次会话固定占用的 token（Always-on，即名字、描述和 `when_to_use`）和每次调用 skill 或 agent 时的 token（On-invoke，即正文）。有可用的登录或 API key 时用 `count_tokens` 计数，取不到时按字符数估算，数字前带 `~`。没有 `--json`。找不到插件时退出码为 1。

```text
Full Plugin (full) 1.2.3
  Description: first line
      second line
  Source: full@inline

Component inventory
  Skills (2)  alpha, run
  Agents (1)  helper
  Hooks (2)  PreToolUse, Stop  (harness-only — no model context cost)
  MCP servers (1)  srv  (tool schemas resolved at runtime; not counted)
  LSP servers (1)  ls  (no model context cost)

Projected token cost
  Always-on:   ~17 tok   added to every session

Per-component (rounded)
  component  always-on  on-invoke
  alpha           < 20       ~250
  helper          < 20       < 20
  run             < 20       < 20

  On-invoke cost is paid each time a skill or agent fires.
  Token counts are estimates and may differ from actual usage.
```

（这段来自 `pluginDetails.test.ts` 的估算模式。）

**查看和设置插件选项：`claude plugin configure <名字>@<市场>`。** 插件在 `plugin.json` 的 `userConfig` 里声明的选项，这里列出每一项是否必填（required / optional）、是否敏感（sensitive）、是否已设置（set / not set）。必须写完整 ID（`claude plugin list` 显示的那个），已停用的插件也能查。`--json` 输出 `pluginId`、`displayName`、`schema`、`inputs`、`choices`、`configured`、`unconfigured`，敏感选项的值不输出。

要在命令行里保存，用 `--values-stdin` 从标准输入传一个「值全是字符串」的 JSON 对象：

```bash
echo '{"region":"eu"}' | claude plugin configure demo@mk --values-stdin
# Configuration saved. Restart Claude Code to apply it.
```

- 没写到的选项保留原值；空字符串不会覆盖已保存的敏感值，也不会写进数字类型的选项。
- 字符串会按选项类型转成布尔值或数字，并检查 `min` / `max`、可选值和必填项。未声明的选项、超过 64 KB 的值、多行的值都会被拒绝；整个输入不能超过 256 KB。
- 敏感选项存进系统的安全存储（macOS 钥匙串等），其他选项写进用户设置的 `pluginConfigs`。报错信息里如果出现了你传入的敏感值，会换成 `…`。
- 带 `--json` 时，保存成功输出 `saved`，被拒绝时输出 `refused`（含选项名和原因）。

**从模板新建插件：`claude plugin init <名字>`（别名 `new`）。** 在 `~/.claude/skills/<名字>/` 生成 `.claude-plugin/plugin.json` 和 `SKILL.md`，下次启动自动以 `<名字>@skills-dir` 加载，或运行 `/reload-plugins` 立即加载。`--with skills agents hooks mcp lsp output-style channel` 额外生成对应组件的样例；`--author`、`--author-email` 默认取 git 的 `user.name`、`user.email`；`--description` 写进清单。目标已有 `.claude-plugin/` 时需要 `--force`，其余已存在的文件默认保留。名字含空格、路径分隔符或 `..` 时拒绝，不是 kebab-case 只给警告。模板与官方 2.1.329 逐字节相同。

**skills 目录插件（`<名字>@skills-dir`）。** `~/.claude/skills/<名字>/` 和 `./.claude/skills/<名字>/` 里带 `.claude-plugin/plugin.json` 的文件夹会作为插件自动加载，不用安装；只有 `SKILL.md` 的文件夹仍按普通 skill 处理。项目级的要在信任当前工作区后才加载，未信任时 `claude plugin list` 会提示跳过了几个。用 `claude plugin disable|enable|details <名字>@skills-dir` 管理，删除文件夹即卸载。已安装的插件或 `--plugin-dir` 加载的插件和它同名时，它不加载，`plugin list` 里显示原因。文件夹自己的 `SKILL.md` 仍是普通 skill，插件另外提供的 skill 放在 `skills/` 下。组织可以在托管设置里管住这个扫描：`blockedMarketplaces` 里写 `{"source":"skills-dir"}` 就关闭；设了 `strictKnownMarketplaces` 时默认也关闭，要在其中加上 `{"source":"skills-dir"}` 才开启。关闭时 `plugin init` 会报错。`skills-dir` 不能用作 marketplace 名。

**发布插件时打 git tag：`claude plugin tag [路径]`。** 在插件目录（默认当前目录）运行，会创建一个带注释的 tag，名字是 `<插件名>--v<版本号>`，指向 `HEAD`：

```bash
claude plugin tag ./standup --dry-run   # 只打印要执行的 git 命令
claude plugin tag ./standup --push      # 创建后推到 origin
```

- 依次在 `<路径>/.claude-plugin/plugin.json`、`<路径>/plugin.json` 找清单，路径本身是文件时直接用它。还会从插件目录往上找到 git 仓库根，找列出这个插件的 `marketplace.json`。
- 先跑和 `claude plugin validate` 相同的检查，警告逐行列出，有错误就停止。版本号取 `plugin.json` 的 `version`，没有时取 marketplace 条目的 `version`；两边都写了但不一致、版本不是合法 semver、tag 名不是合法的 git 引用名、不在 git 仓库里，都会停止。
- 插件目录或 `marketplace.json` 有未提交的改动、或者 tag 已经存在时也会停止，`-f` / `--force` 跳过这两项检查（推送时也带 `--force`）。
- `-m <消息>` 设置 tag 注释，`%s` 替换成版本号，默认是 `<插件名> <版本号>`。`--push` 推到 `--remote <名字>`（默认 `origin`）；remote 名只能由字母、数字和 `._/-` 组成，且以字母或数字开头，否则不推送，已创建的本地 tag 保留。不加 `--push` 时最后一行给出推送命令。

**取回被搁置的插件选项和密钥：`claude plugin restore-set-aside <插件 ID>`。** 组织声明的 marketplace 替换了同名的另一个来源时，原来存给这些插件的选项和密钥会被搁置，存在用户设置 `pluginConfigs` 和安全存储里键名为 `.set-aside/<时间戳>/<插件 ID>` 的条目下。`claude plugin list` 发现有搁置项时，会在末尾提示可以用这个命令处理。

- 不加参数时把这个插件 ID 的搁置项合并回原来的位置，现有的值优先；`--discard` 直接删除搁置项。
- 不检查插件是否已安装。还原后，以后装在这个 ID 下的插件都能读到这些值；插件存在自己数据目录里的文件不会被移动。
- 没有搁置项时输出 `No options or secrets are set aside for <插件 ID>.`，退出码为 0，不改写设置文件。

**列出已安装的插件：`claude plugin list`。** 直接从本地目录 marketplace 读取的插件多一行 `Read from: <目录>`，版本取该目录 `plugin.json` 里的版本。user 设置里停用、但 project 或 local 设置又启用的插件仍会加载，多一行 `Note: Disabled in ~/.claude/settings.json but still loads — project settings enable it, which overrides your user setting`。`--json` 的每一项另有 `readFromFolder`、`folderVersion`、`notes`、`projectEnabled` 字段。

**找不到插件时：** `claude plugin install nope@mk` 在 `mk` 里找不到插件时提示 ``Plugin "nope" not found in marketplace "mk". Your local copy may be out of date — try `claude plugin marketplace update mk`.``。

**删除 marketplace：`claude plugin marketplace remove <名字>`。** 从这个 marketplace 装的插件会一起卸载，输出逐个列出：

```text
✔ Successfully removed marketplace: mk
Also uninstalled 2 plugins from this marketplace:
  base@mk
  child@mk
The removal also deletes their saved options, secrets and data where it can.
To use a plugin again, add the marketplace back and reinstall the plugin.
```

**校验 marketplace：`claude plugin validate <marketplace 目录>`。** 除了 `marketplace.json`，还会校验每个本地条目（`source` 以 `./` 开头）的 `plugin.json`，这些结果的路径前缀为 `plugins[i] plugin.json → `；任何一个条目的 `plugin.json` 有错误，整体校验就失败。缺少描述的警告路径写作 `description`。


## 评测插件：`claude plugin eval`

在插件根目录的 `evals/`（或 manifest 的 `experimental.evals`、`--eval-dir`）下放评测用例，每个用例一个目录：`case.yaml`，或 `prompt.md` 加 `graders/*.md`。

```bash
claude plugin eval init                  # 在终端里通过对话编写用例；init --bare greet 生成空白模板
claude plugin eval ./my-plugin --runs 1 --ablation none
claude plugin eval my-plugin@team-tools --tag fast --json   # 已安装的插件，结果写到当前目录的 evals/results/
```

- 每次运行是一个独立的 `claude -p` 子进程：临时 git 工作区，独立的 `CLAUDE_CONFIG_DIR`。
- 每次运行都有 `Agent` `Read` `Skill`；`Glob` `Grep` 只在用例 `allowed_tools` 或 `--allow-tools` 写出时提供；`Bash` `Write` `Edit` `NotebookEdit` `WebFetch` 和 `mcp__*` 必须用 `--allow-tools` 授权，否则提示 `not granted`。
- 指定路径时若识别出插件，默认 `--ablation with-without`：每个用例再跑一组不带插件的基线，报告 Δ；`tool_used: Skill` 只作为插件是否触发的指示，不计分。
- 规则 grader：`regex`（`last_message` / `trace` / `files`，`contains` / `not_contains` / `count:N`）、`tool_used`、`tool_order`、`file_exists`。
- 模型 grader：`llm`（`criteria`，`focus` 为 `last_message` / `trace` / `files`）和 `baseline`（与用例目录内的基线 trace JSONL 比较）。judge 每个 grader 投票 3 次，多数 PASS 即通过；`--judge-model` 指定模型，默认小快模型。judge 费用计入 run 的 `costUsd`，另列 `judgeCostUsd`；超过 `--max-cost-usd` 后余下 run 的付费 grader 记为 `skipped: cost ceiling`。
- MCP server：默认只启动有 mock 的。`evals/mocks/<server>/<tool>.md` 的正文是固定回答（可用 `{{input.<字段>}}`），frontmatter 可写 `error: true`、`expect`（调用参数不符即中止 run）或 `type: agent`（由模型扮演 server，可写 `abort_when`）；`_server.md` 让一个 agent 回答多个工具，`_tools.json` 保存 server 的 `tools/list` 结果。agent 的回答录制到结果目录的 `mock-recordings/`，复制到 `mocks/.replay/<server>/` 后不再调用模型。`--allow-real-servers` 让没有 mock 的 server 以你的身份真实启动，`--mocks off` 全部真实启动。mock 工具同样需要 `--allow-tools` 授权。
- 结果写到 `<eval 目录>/results/<时间>/`（或 `--output-dir`）：`aggregate-result.json`、`report.html`（有 run 时）和每次 run 的 `traces/`；`--report <路径>` 把 HTML 报告写到指定位置，`--json` 输出到标准输出，`--json <文件>` 写到文件。
- 退出码：全部用例达到 `--threshold`（默认 1）为 0，否则为 1；触发 `--max-cost-usd` 或认证失败而中途停止为 2。
- 第一次评测某个路径前要确认信任该目录；非交互环境或 CI 用 `--trust-plugin`。

`--publish-report` 不会上传：官方发布到 claude.ai artifacts，本版本只提示 `Publishing is unavailable…` 并保留本地报告。`--scaffold` 与官方一样只输出提示，不运行任何脚本（#1563）。

## 命令行自动化、archive / command 来源与安全保护

- **结构化 `--json` 输出与 `--accept-command <sha256>`**：`claude plugin install`、`update`、`uninstall`、`enable`、`disable`（含 `--all`）支持 `--json`，向 stdout 输出单行结构化结果（含 `command`、`outcome`、`failureCode`、依赖冲突/缺失字段及已安装版本对比，且禁用 `--json` 与 `--prune` 混用）；设置 `CLAUDE_CODE_RESULT_NONCE` 时原样写回结果行并从子进程环境移除。遇到 `headersHelper` 或 `command` 来源需确认命令时，先输出命令说明与 `shownCommand`（含 `sha256`），非交互脚本可传入 `--accept-command <sha256>` 精确批准该条命令。
- **`archive` 与 `command` 插件来源**：支持通过 HTTPS 归档（含 `sha256` 校验、静态 `headers` 与 `headersHelper`）或本地命令输出目录 / ZIP 缓存安装插件。`command` 来源记录 12 位 `contentVersion` 与 `sourceProducerPath`；`mode: "link"` 在链接前校验全部顶层条目，拒绝顶层指向自身、目录外或断链。托管策略 `disableCommandPluginSources`（未设置时依次回退 `allowManagedHooksOnly` 与 `disableAllHooks`）可全局锁定并禁用 `command` 来源插件。
- **Marketplace 安全、更新与显示**：
  - `claude plugin marketplace list`、`/plugin` 与错误提示自动隐藏 URL 中的 `user:password@`、敏感查询参数与 `#fragment`，并为带 `ref` 的 GitHub / Git 来源附加 `@<ref>`；内嵌密码的 SSH/scp git URL（如 `user:pass@host:path`、`ssh://user:pass@…`）会被直接拒绝与过滤。
  - `claude plugin marketplace add` 拒绝将 `policySettings` / `userSettings` 已声明的远端 marketplace 改指向不同远端源；同名换源时显示原来源及撤销方法。
  - `claude plugin marketplace update` 对 Git 来源先用 `git ls-remote` 检测变化，有更新或损坏时重新克隆到暂存目录再原子替换，失败时保留旧克隆。
- **缓存 `.in_use` 在用保护**：会话加载版本缓存插件时会写入 `<版本目录>/.in_use/<pid>` 标记并在退出时删除，14 天过期缓存回收会跳过仍有存活进程占用的版本，避免运行中会话失效。
- **直接 Git URL 安装、热加载与 `.trash` 保护（`2.1.337`–`2.1.348`）**：TUI `/plugin install <git-url | owner/repo | name@marketplace>` 支持一步以 user scope 安装，已打开的会话会自动热加载新安装插件（含其他终端 `claude plugin install` 或 `SessionStart` hook 安装）；Marketplace 更新时会将本地未推送改动备份至 `~/.claude/plugins/.trash`，依赖安装失败时自动回退保留原可用版本。
- **`validate` / `list --json`、卸载清理告警与 64 KB Frontmatter 上限（`2.1.333`–`2.1.352`）**：`claude plugin validate` 新增 `Runs:` 列表展示声明执行的命令与服务，`bin/` 目录降为 note 不再使 `--strict` 失败，并对无效路径/数组格式 `hooks` 发出警告；`claude plugin list --json` 新增 `requiredByOrganization` 并对 `.mcpb`/`.dxt` 保留 `${user_config.*}` 占位符；`uninstall` / `prune` / 移除 marketplace 无法删除已保存选项或密钥时发出结构化警告；skill / command / agent frontmatter 超过 64 KB 时拒绝加载并在 `/status` 指明文件。

## 临时试用，不安装

```bash
claude --plugin-dir ./my-plugin            # 用本地目录，只对本次会话生效
claude --plugin-url https://example.com/my-plugin.zip   # 下载 zip，只对本次会话生效
```

两个参数都可以重复写多次。`--plugin-url` 限时 30 秒、最大 256 MiB，下载到只有你能读的会话临时目录。公司可在托管设置里用 `disableSideloadFlags: true` 禁止这两个参数。

## 命令速查

| 命令 | 作用 |
| --- | --- |
| `/plugin` | 打开插件管理界面 |
| `/plugin marketplace add <路径或 owner/repo>` | 添加 marketplace |
| `/reload-plugins` | 不重启，应用安装 / 更新 / 启停（关闭 `/plugin` 菜单时有改动会自动执行） |
| `claude plugin install <名字>@<市场> [--marketplace <源>] [--json] [--accept-command <sha256>]` | 命令行安装，连同 `dependencies` 一起装（另有 `list` `enable` `disable` `update` `uninstall` `validate` `marketplace` 子命令，均支持或按需支持 `--json`） |
| `claude plugin validate <路径>` | 检查插件或 marketplace 清单写得对不对 |
| `claude plugin eval [路径或插件] [--runs N] [-j N] [--case <glob>] [--tag <标签>] [--json [文件]]` | 运行插件的评测用例并生成报告；`eval init` 引导编写用例，`--bare <名字>` 生成空白用例 |
| `claude plugin details <名字>` | 列出插件里的 skill、agent、hook、MCP / LSP server，估算 token 占用 |
| `claude plugin configure <名字>@<市场> [--json] [--values-stdin]` | 查看插件选项和设置状态；`--values-stdin` 从标准输入保存 |
| `claude plugin init\|new <名字> [--with <组件...>] [--author <名字>] [--author-email <邮箱>] [--description <文字>] [-f]` | 在 `~/.claude/skills/<名字>/` 生成插件模板，作为 `<名字>@skills-dir` 自动加载 |
| `claude plugin tag [路径] [--dry-run] [-f] [-m <消息>] [--push] [--remote <名字>]` | 校验清单后创建 `<名字>--v<版本>` git tag |
| `claude plugin prune [--dry-run] [-s <范围>] [-y]` | 移除不再被需要的自动安装依赖（别名 `autoremove`） |
| `claude plugin uninstall <插件> --prune [-y]` | 卸载并清理不再需要的自动安装依赖 |
| `claude plugin restore-set-aside <插件 ID> [--discard]` | 还原或删除被搁置的插件选项和密钥 |

## 设置

| 配置项 | 写法 | 说明 |
| --- | --- | --- |
| `enabledPlugins` | `{"standup@team-tools": true}` | 启用 / 停用 |
| `favoritePlugins`（用户设置） | 插件 ID 数组 | 收藏，由界面维护 |
| `defaultEnabled`（插件或 marketplace 清单） | `true` / `false` | 安装时默认是否启用 |
| `pluginRedirects`（托管设置，`2.1.352`） | `{"old@src": "new@managed"}` | 仅 `policySettings` 生效；支持链式重定向与环检测，平滑迁移并继承启用状态与非敏感选项（不迁移密钥） |
| `disableSideloadFlags`（托管设置） | `true` | 禁止 `--plugin-dir` / `--plugin-url` |
| `disableCommandPluginSources`（托管设置） | `true` / `false` | 锁定/放行 `command` 来源插件（未设时回退 `allowManagedHooksOnly` 与 `disableAllHooks`） |

来源为 npm 包的插件安装时带 `--ignore-scripts`，不会运行包里的 `preinstall` / `postinstall` 等生命周期脚本。

## 已知问题

- `--plugin-url` 只接受 `http` / `https`；写成 `ftp://…` 等其他协议时这个插件不会加载，启动时也没有提示；官方 2.1.303 同样不提示。
- 在 `/plugin` 里安装插件后，要关闭菜单才生效，安装结果只显示 `✓ Installed <name>.`；官方 2.1.329 在菜单里就地启用并显示 `Plugin is now active.`。
- `claude plugin eval` 和官方 2.1.332 的差异：`tracePath` 指向结果目录 `traces/` 中保留的 trace（官方指向运行后即删除的临时文件）；子进程的参数不同（插件和 MCP server 通过 `--mcp-config` 传入），靠独立配置目录隔离，没有系统级沙箱；没有 mock 的 server 不启动替身进程；没有写出 `Glob` / `Grep` 时子进程不提供这两个工具（官方总是提供）；agent mock 回放文件名的哈希与官方不同；认证失败时不保留临时目录；`-j` 大于 1 时各 run 的输出顺序不固定。
- `claude plugin details` 显示的是插件加载器实际加载的内容。和官方 2.1.329 不同：manifest 写了 `skills` 时只加载写出的路径，不再加载默认的 `skills/` 目录；插件根目录下的 `SKILL.md` 不算作 skill。
- 本 fork 有意不内置官方 2.1.332 的 `anthropic-plugin-directory`（`Built in (Anthropic Directory)`）：本仓库不连接官方第一方在线插件目录后端，未配置外部 marketplace 时 `claude plugin marketplace list` 直接输出 `No marketplaces configured`，不在列表中默认展示无法访问的内置官方目录（#1674）。

## 说明

画面来自实际运行（全屏渲染，110×30），用的是上面这个本地 `team-tools` marketplace；列表中的其他插件来自自动登记的 Esonhugh-Marketplace。
