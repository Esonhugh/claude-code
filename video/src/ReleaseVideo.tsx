import { Audio } from "@remotion/media";
import { AbsoluteFill, interpolate, Series, staticFile, useVideoConfig } from "remotion";
import { Background } from "./Background";
import { Chapter, chapterFrames, ChapterProps } from "./scenes/Chapter";
import { DESKTOP_FRAMES, DesktopScene } from "./scenes/DesktopScene";
import { Diff, DIFF_FRAMES } from "./scenes/Diff";
import { Hook, HOOK_FRAMES } from "./scenes/Hook";
import { Intro, INTRO_FRAMES } from "./scenes/Intro";
import { MODS_FRAMES, ModsScene } from "./scenes/ModsScene";
import { More, MORE_FRAMES } from "./scenes/More";
import { Outro, OUTRO_FRAMES } from "./scenes/Outro";

const sessionConfigChapter: Omit<ChapterProps, "index"> = {
  question: "插件全开太挤，全关不够用？",
  answer: "一个会话一套装备，改完无损续聊。",
  shots: [
    {
      kind: "image",
      file: "web-session-config-picker.png",
      width: 1346,
      height: 881,
      focus: { x: 430, y: 415, w: 690, h: 170 },
      label: "起始页一键切换配置方案",
      badge: "web-session-config",
    },
    {
      kind: "image",
      file: "web-session-config-dialog.png",
      width: 1346,
      height: 881,
      focus: { x: 115, y: 295, w: 1110, h: 415 },
      label: "插件、MCP、Channel、Hooks 逐会话开关",
      badge: "支持 --resume 无损重启",
    },
    {
      kind: "image",
      file: "web-session-config-coordinator.png",
      width: 1346,
      height: 881,
      focus: { x: 315, y: 575, w: 715, h: 105 },
      label: "项目协调者绑定专属方案",
      badge: "SQLite 持久化",
    },
  ],
};

const forkMemoryChapter: Omit<ChapterProps, "index"> = {
  question: "想试新思路，怕搞乱当前对话？",
  answer: "/fork 后台分身，记忆带 30 天后悔药。",
  shots: [
    {
      kind: "sim",
      frames: 90,
      footer: { text: "/tasks → Forks · Scheduled · Goal · Earlier in this session", color: "suggestion" },
      steps: [
        { at: 4, type: "prompt", text: "/fork 试试把缓存层改成 SQLite FTS5" },
        { at: 18, type: "spinner", verb: "Forking", until: 32 },
        { at: 32, type: "tool", name: "ForkSession", args: "dev ⑂ 试试把缓存层改成 SQLite FTS5", color: "suggestion" },
        { at: 42, type: "line", text: "⑂ 后台分身已启动 · /tasks 新增 Forks / Scheduled / Goal 分组", color: "suggestion", highlight: true },
        { at: 58, type: "line", text: "● 前台主会话零中断，随时切入分身对话", color: "success" },
        { at: 72, type: "done", verb: "Worked", seconds: 2 },
      ],
      labelAt: 42,
      label: "/fork 对话分身 · /tasks 全景分组",
      badge: "dev · #1412",
    },
    {
      kind: "sim",
      frames: 90,
      footer: { text: "memory-trash/<project>/ · 60 天未用才提示过时", color: "success" },
      steps: [
        { at: 4, type: "prompt", text: "更新 staging 部署规则，保留旧版以防万一" },
        { at: 18, type: "spinner", verb: "Recalling", until: 30 },
        { at: 30, type: "tool", name: "Recall", args: "\"staging deploy\"", color: "success" },
        { at: 40, type: "tool", name: "Remember", args: "action: \"remember\", name: \"deploy-target\"", color: "success" },
        { at: 52, type: "result", text: "Saved · 旧版移入 memory-trash/ (30 天可恢复)", color: "success", highlight: true },
        { at: 72, type: "done", verb: "Brewed", seconds: 1 },
      ],
      labelAt: 48,
      label: "Recall + Remember · 30 天记忆回收站",
      badge: "dev · #1662",
    },
  ],
};

const evalCodeChapter: Omit<ChapterProps, "index"> = {
  question: "写的 Skill 和插件，到底稳不稳？",
  answer: "自带评测跑分台，LLM 裁判出报告。",
  shots: [
    {
      kind: "sim",
      frames: 120,
      footer: { text: "evals/case.yaml · --ablation · --max-cost-usd · traces/", color: "success" },
      steps: [
        { at: 4, type: "prompt", text: "claude plugin eval ./my-plugin --runs 3 --judge-model haiku --report out/report.html" },
        { at: 22, type: "spinner", verb: "Evaluating", until: 36 },
        { at: 36, type: "tool", name: "MockMCP", args: "evals/mocks/github/*.md · 无需真实服务", color: "suggestion" },
        { at: 50, type: "line", text: "regex ✔  ·  tool_order ✔  ·  llm-judge (3/3 票通过) ✔", color: "success" },
        { at: 68, type: "result", text: "PASS 12/12 · report.html & traces/ 已生成", color: "success", highlight: true },
        { at: 92, type: "done", verb: "Cooked", seconds: 18 },
      ],
      labelAt: 64,
      label: "自带跑分台：LLM 裁判 + Mock MCP + HTML 报告",
      badge: "claude plugin eval",
    },
    {
      kind: "image",
      file: "code-mode-source.png",
      width: 952,
      height: 493,
      focus: { x: 8, y: 44, w: 710, h: 112 },
      label: "Code Mode：Ctrl+E 展开脚本并实时搜索",
      badge: "REPL · dev #1400",
    },
  ],
};

export const CHAPTER_2_FRAMES = chapterFrames(sessionConfigChapter.shots);
export const CHAPTER_3_FRAMES = chapterFrames(forkMemoryChapter.shots);
export const CHAPTER_4_FRAMES = chapterFrames(evalCodeChapter.shots);

export const RELEASE_DURATION =
  HOOK_FRAMES +
  INTRO_FRAMES +
  DESKTOP_FRAMES +
  CHAPTER_2_FRAMES +
  CHAPTER_3_FRAMES +
  CHAPTER_4_FRAMES +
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
      <Series.Sequence name="Chapter 1 Desktop" durationInFrames={DESKTOP_FRAMES}>
        <DesktopScene />
      </Series.Sequence>
      <Series.Sequence name="Chapter 2 Session Config" durationInFrames={CHAPTER_2_FRAMES}>
        <Chapter index={2} {...sessionConfigChapter} />
      </Series.Sequence>
      <Series.Sequence name="Chapter 3 Fork & Memory" durationInFrames={CHAPTER_3_FRAMES}>
        <Chapter index={3} {...forkMemoryChapter} />
      </Series.Sequence>
      <Series.Sequence name="Chapter 4 Eval & Code Mode" durationInFrames={CHAPTER_4_FRAMES}>
        <Chapter index={4} {...evalCodeChapter} />
      </Series.Sequence>
      <Series.Sequence name="Chapter 5 Mods" durationInFrames={MODS_FRAMES}>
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
