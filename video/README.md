# v2.1.299 宣传视频项目（`video/`）

本目录是面向 `dev` 分支（未来 `v2.1.299`）的独立 Remotion 宣传视频工程，规格为 `1920x1080`、30fps、总长 62 秒（1860 帧），全部镜头按 120 BPM（15 帧/拍）硬切卡点。

## 目录结构

| 文件 / 目录 | 说明 |
| --- | --- |
| `src/ReleaseVideo.tsx` | 主合成 `Release299`，串联开场痛点、主标题、5 个特性章节、快闪补充、对比与结尾 |
| `src/Cover.tsx` | `1920x1080` 静态封面合成 `Release299Cover` |
| `src/Root.tsx` | 注册 `Release299`、`Release299Cover` 与 `Scenes/` 下各独立分镜 |
| `src/scenes/Hook.tsx` | 3 条 2.1.299 核心痛点划掉开场（165 帧） |
| `src/scenes/Intro.tsx` | Clawd 降落重击、第 6 秒落拍标题（120 帧） |
| `src/scenes/DesktopScene.tsx` | Electron 零端口桌面端（`claude web --stdio`）浅深色联动与三端配置隔离（225 帧） |
| `src/scenes/Chapter.tsx` | 通用问答章节模板，支持截图聚光灯推近与脚本化终端回放 |
| `src/scenes/ModsScene.tsx` | `token-weather`、`blast-radius`、`replay-theater` 与 Mods 2.1.329 运行时卡片（165 帧） |
| `src/scenes/More.tsx` | 8 项快闪特性（`plugin init`、`archive`、`plugin details`、`defer`、`Refusal` 等，150 帧） |
| `src/scenes/Diff.tsx` | 5 组「默认痛点 VS 2.1.299」对比（180 帧） |
| `src/scenes/Outro.tsx` | `dev` 分支本地构建命令与 `2.1.299-dev` 结尾（180 帧） |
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
bun run render:cover   # 导出封面图 out/cover-2.1.299.png
bun run render         # 导出完整视频 out/release-2.1.299.mp4
```

`public/shots` 与 `public/desktop-build` 分别指向 `../docs/features/images` 与 `../desktop/build`。
