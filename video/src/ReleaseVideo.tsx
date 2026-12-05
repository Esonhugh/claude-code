import { Audio } from "@remotion/media";
import { AbsoluteFill, interpolate, Series, staticFile, useVideoConfig } from "remotion";
import { Background } from "./Background";
import { BENCHMARK_FRAMES, BenchmarkScene } from "./scenes/BenchmarkScene";
import { Chapter, chapterFrames, ChapterProps } from "./scenes/Chapter";
import { DESKTOP_FRAMES, DesktopScene } from "./scenes/DesktopScene";
import { Diff, DIFF_FRAMES } from "./scenes/Diff";
import { Hook, HOOK_FRAMES } from "./scenes/Hook";
import { Intro, INTRO_FRAMES } from "./scenes/Intro";
import { MODS_FRAMES, ModsScene } from "./scenes/ModsScene";
import { More, MORE_FRAMES } from "./scenes/More";
import { Outro, OUTRO_FRAMES } from "./scenes/Outro";

const openaiAdvisorChapter: Omit<ChapterProps, "index"> = {
  question: "官方锁死自家模型？",
  answer: "ChatGPT 账号直连，Codex 应用与红蓝队全通。",
  shots: [
    {
      kind: "sim",
      frames: 90,
      footer: { text: "OpenAI Provider · ChatGPT OAuth · Credits 余额与重置券 (#1545)", color: "suggestion" },
      steps: [
        { at: 4, type: "prompt", text: "@codex-app:github 查最近 PR 并用 apply_patch 批量修复" },
        { at: 18, type: "spinner", verb: "Patching", until: 30 },
        { at: 30, type: "tool", name: "CodexApp", args: "\"github\" · 直接调用 ChatGPT 已连应用", color: "suggestion" },
        { at: 42, type: "tool", name: "apply_patch", args: "Update 3 files · 逐文件走 Claude 权限与 Hook", color: "success" },
        { at: 54, type: "result", text: "提示缓存零失效 · ChatGPT 额度与重置券直查", color: "success", highlight: true },
        { at: 72, type: "done", verb: "Cooked", seconds: 4 },
      ],
      labelAt: 50,
      label: "ChatGPT 订阅直连 + @codex-app + apply_patch",
      badge: "官方无 OpenAI 模式",
    },
    {
      kind: "sim",
      frames: 90,
      footer: { text: "/daybreak [blue|red|off] · 本地 Advisor 跨模型跨网关把关", color: "warning" },
      steps: [
        { at: 4, type: "prompt", text: "/daybreak red" },
        { at: 20, type: "result", text: "Daybreak set to red → access_programs: {\"cyber\": \"daybreak_red\"}", color: "warning", highlight: true },
        { at: 36, type: "prompt", text: "/advisor Opus 5.5" },
        { at: 50, type: "tool", name: "LocalAdvisor", args: "快模型干活 · 关键节点请教强模型把关", color: "suggestion" },
        { at: 62, type: "result", text: "OpenAI 与自建网关同样可用，不受官方服务端限制", color: "success", highlight: true },
        { at: 76, type: "done", verb: "Cogitated", seconds: 3 },
      ],
      labelAt: 52,
      label: "/daybreak 红蓝队安全档位 + 本地跨网关 Advisor",
      badge: "Fork 独占",
    },
  ],
};

const memoryCompactChapter: Omit<ChapterProps, "index"> = {
  question: "记忆靠云端开关，窗口一刀切？",
  answer: "SQLite 全文引擎 + 30 天后悔药，压缩按模型锁死。",
  shots: [
    {
      kind: "sim",
      frames: 90,
      footer: { text: "SQLite FTS5 默认开启 · scopes: project + user + 历史 session", color: "success" },
      steps: [
        { at: 4, type: "prompt", text: "搜一下别的项目怎么配的部署密钥，同步到当前项目" },
        { at: 18, type: "spinner", verb: "Recalling", until: 30 },
        { at: 30, type: "tool", name: "Recall", args: "\"deploy secret\" · 跨项目 + 历史会话全文检索", color: "suggestion" },
        { at: 42, type: "tool", name: "Remember", args: "action: \"remember\", name: \"deploy-target\"", color: "success" },
        { at: 54, type: "result", text: "已写入 FTS5 · 被覆盖旧版移入 memory-trash/ (保留 30 天)", color: "success", highlight: true },
        { at: 72, type: "done", verb: "Brewed", seconds: 1 },
      ],
      labelAt: 50,
      label: "SQLite FTS5 跨项目秒搜 + 30 天记忆回收站",
      badge: "Fork 独占 #1662",
    },
    {
      kind: "sim",
      frames: 90,
      footer: { text: "modelSettings.<model>.autoCompactWindow · compact.mode: \"codex\"", color: "suggestion" },
      steps: [
        { at: 4, type: "prompt", text: "/autocompact 200k" },
        { at: 20, type: "result", text: "1M 模型锁在 200k 自动压缩 · Codex 模式只留用户原话", color: "success" },
        { at: 38, type: "prompt", text: "/effort ultracode" },
        { at: 54, type: "result", text: "Effort: ultracode · Workflow 子代理突破全局并发上限", color: "suggestion", highlight: true },
        { at: 72, type: "done", verb: "Churned", seconds: 2 },
      ],
      labelAt: 50,
      label: "按模型锁压缩水位 · Codex 压缩 · ultracode 并发解封",
      badge: "Fork 独占",
    },
  ],
};

export const CHAPTER_2_FRAMES = chapterFrames(openaiAdvisorChapter.shots);
export const CHAPTER_3_FRAMES = chapterFrames(memoryCompactChapter.shots);

export const RELEASE_DURATION =
  HOOK_FRAMES +
  INTRO_FRAMES +
  DESKTOP_FRAMES +
  CHAPTER_2_FRAMES +
  CHAPTER_3_FRAMES +
  BENCHMARK_FRAMES +
  MODS_FRAMES +
  MORE_FRAMES +
  DIFF_FRAMES +
  OUTRO_FRAMES;

const Music: React.FC = () => {
  const { durationInFrames } = useVideoConfig();
  return (
    <Audio
      src={staticFile("audio/music.wav")}
      volume={(f) => interpolate(f, [0, durationInFrames - 60, durationInFrames], [0.55, 0.55, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })}
    />
  );
};

export const ReleaseVideo: React.FC = () => (
  <AbsoluteFill>
    <Background />
    <Music />
    <Series>
      <Series.Sequence name="Hook" durationInFrames={HOOK_FRAMES}>
        <Hook />
      </Series.Sequence>
      <Series.Sequence name="Intro" durationInFrames={INTRO_FRAMES}>
        <Intro />
      </Series.Sequence>
      <Series.Sequence name="Chapter 1 Web & Desktop" durationInFrames={DESKTOP_FRAMES}>
        <DesktopScene />
      </Series.Sequence>
      <Series.Sequence name="Chapter 2 OpenAI & Advisor" durationInFrames={CHAPTER_2_FRAMES}>
        <Chapter index={2} {...openaiAdvisorChapter} />
      </Series.Sequence>
      <Series.Sequence name="Chapter 3 Memory & Compaction" durationInFrames={CHAPTER_3_FRAMES}>
        <Chapter index={3} {...memoryCompactChapter} />
      </Series.Sequence>
      <Series.Sequence name="Chapter 4 Gateway & Benchmark" durationInFrames={BENCHMARK_FRAMES}>
        <BenchmarkScene />
      </Series.Sequence>
      <Series.Sequence name="Chapter 5 Ecosystem" durationInFrames={MODS_FRAMES}>
        <ModsScene />
      </Series.Sequence>
      <Series.Sequence name="More" durationInFrames={MORE_FRAMES}>
        <More />
      </Series.Sequence>
      <Series.Sequence name="Diff" durationInFrames={DIFF_FRAMES}>
        <Diff />
      </Series.Sequence>
      <Series.Sequence name="Outro" durationInFrames={OUTRO_FRAMES}>
        <Outro />
      </Series.Sequence>
    </Series>
  </AbsoluteFill>
);
