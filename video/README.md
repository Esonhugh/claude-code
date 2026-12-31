# v2.1.302 宣传视频项目（`video/`）

[宣传视频](https://github.com/user-attachments/assets/e3faf147-ac93-445d-a297-8ae1bc8e7941)，本目录是面向 `dev` 分支（`v2.1.302`）的独立 Remotion 宣传视频工程，聚焦**官方没有、本 fork 独有**的核心特性，规格为 `1920x1080`、30fps、总长 78 秒（2340 帧），全部镜头按 120 BPM（15 帧/拍）硬切卡点（成片上传至仓库附件，不入 Git）。

## 目录结构

| 文件 / 目录 | 说明 |
| --- | --- |
| `src/ReleaseVideo.tsx` | 主合成 `Release302`，串联痛点开场、主标题、6 个 fork 独占章节、8 项快闪、差异对比与结尾 |
| `src/Cover.tsx` | `1920x1080` 静态封面合成 `Release302Cover` |
| `src/Root.tsx` | 注册 `Release302`、`Release302Cover` 与 `Scenes/` 下各独立分镜 |
| `src/scenes/Hook.tsx` | 直击官方痛点开场（165 帧） |
| `src/scenes/Intro.tsx` | Clawd 降落重击、第 6 秒落拍标题 `BEYOND OFFICIAL · FORK EXCLUSIVE`（120 帧） |
| `src/scenes/DesktopScene.tsx` | 悬浮多卡工作台 + Electron 零端口桌面端（`claude web --stdio`）、三端配置隔离、4 分区逐会话配装与 3 作用域 `/config` 热重载（225 帧） |
| `src/scenes/Chapter.tsx` | 通用问答章节模板，支持截图聚光灯推近与脚本化终端回放（Chapter 2：Google Gemini API Key 直连/`apply_patch` 多文件 Diff/`/plugin` Codex Apps 面板与 `@codex-app`/`/daybreak` 红蓝队档位，405 帧；Chapter 3：SQLite FTS5/30 天记忆回收站/400k 甜点区 `/autocompact`/`ultracode`，225 帧） |
| `src/scenes/BenchmarkScene.tsx` | 网关模型自动发现与 `/model` 按 `/` 搜索（#1716）+ `bench/` 实测对比柱状动画（6 轮省 63% Token 等，225 帧） |
| `src/scenes/CustomScene.tsx` | Chapter 5 深度自定义专场：品牌与状态栏换肤（`uiName` / `clawd.txt` / 三端 `icon.png` / `statusLine` + `goal.active`）、Mods 2.1.352（150 Events）运行时改造（`Blast Radius` / `Token Weather`）、`/keybindings` 热重载 + Vim `VISUAL` 选区 + 自然语言 `autoMode` + `skillOverrides`（270 帧） |
| `src/scenes/ModsScene.tsx` | Chapter 6 生态破壁：直驱 VS Code 官方插件、免登录免灰度 Channels、`versionNumber` 伪装（默认对齐 `2.1.352`）、纯净内置 `Esonhugh-Marketplace` + 私有源与 `claude plugin eval`（165 帧） |
| `src/scenes/More.tsx` | 8 项 fork 独占快闪（API Key 看 `/usage`、纯前端看 PPTX、`/skill-doctor`、`/goal`、Direct Connect、SSH、跨网关 `/advisor`、可读源码，150 帧） |
| `src/scenes/Diff.tsx` | 6 组「官方限制 VS EsonClaw」对比（含 Gemini 直连、悬浮多卡工作台、`claude reset-identity` 与品牌/150 事件 Mods 深度定制，210 帧） |
| `src/scenes/Outro.tsx` | 安装与 CLI/Web/桌面三栖启动结尾（180 帧） |
| `src/TerminalSim.tsx` | 终端交互回放器，复用 `../src/constants/turnCompletionVerbs.ts` |
| `scripts/make-audio.mjs` | 纯 Bun/JS 合成 44.1 kHz 16-bit PCM 配乐与音效到 `public/audio/`（不依赖 `ffmpeg`） |
| `scripts/make-fonts.sh` | 从 Google Fonts 按 `src/` 实际用到字符抽取离线子集到 `public/fonts/` |

## 素材准备与渲染

```bash
cd video
bun install
bun run audio          # 生成 public/audio/*.wav
bun run fonts          # 文案有新增字符时运行，下载字体子集到 public/fonts/
bun run lint           # ESLint + TypeScript 检查
bun run dev            # 启动 Remotion Studio 预览
bun run render:cover   # 导出封面图 out/cover-2.1.302.png
bun run render         # 导出完整视频 out/release-2.1.302.mp4
```

`public/shots` 与 `public/desktop-build` 分别指向 `../docs/features/images` 与 `../desktop/build`。
