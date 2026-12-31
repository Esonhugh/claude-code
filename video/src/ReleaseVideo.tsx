import { Audio } from "@remotion/media";
import { AbsoluteFill, interpolate, Series, staticFile, useVideoConfig } from "remotion";
import { Background } from "./Background";
import { BENCHMARK_FRAMES, BenchmarkScene } from "./scenes/BenchmarkScene";
import { Chapter, chapterFrames, ChapterProps } from "./scenes/Chapter";
import { CUSTOM_FRAMES, CustomScene } from "./scenes/CustomScene";
import { DESKTOP_FRAMES, DesktopScene } from "./scenes/DesktopScene";
import { Diff, DIFF_FRAMES } from "./scenes/Diff";
import { Hook, HOOK_FRAMES } from "./scenes/Hook";
import { Intro, INTRO_FRAMES } from "./scenes/Intro";
import { MODS_FRAMES, ModsScene } from "./scenes/ModsScene";
import { More, MORE_FRAMES } from "./scenes/More";
import { Outro, OUTRO_FRAMES } from "./scenes/Outro";

export const openaiChapter: Omit<ChapterProps, "index"> = {
  question: "官方锁死自家模型？",
  answer: "ChatGPT、Gemini 与网关直连，原生能力全通。",
  shots: [
    {
      kind: "sim",
      frames: 90,
      fontSize: 27,
      title: "CLAUDE_CODE_USE_GEMINI=1 claude — ~/work",
      footer: { text: "原生 v1beta SSE · x-goog-api-key 请求头认证 · CLI / Web / Desktop 与自建代理全通", color: "suggestion" },
      steps: [
        { at: 3, type: "line", text: "Configure Gemini API · GEMINI_API_KEY: **************** (~/.gemini/auth.json)", color: "suggestion" },
        { at: 12, type: "result", text: "Base URL: https://generativelanguage.googleapis.com · GET /models 自动发现", color: "success" },
        { at: 24, type: "prompt", text: "查 Gemini 结构化输出规范并校验 Schema 清洗逻辑" },
        { at: 36, type: "spinner", verb: "Grounding", until: 46 },
        { at: 46, type: "tool", name: "WebSearch", args: "\"Gemini responseSchema\" · googleSearch + urlContext", color: "suggestion" },
        { at: 58, type: "result", text: "gemini-4-carbon (1M) · thoughtSignature 跨轮保留 · 95% 隐式缓存折扣", color: "success", highlight: true },
      ],
      inputPreview: { at: 58, text: "/status  →  API provider: Google Gemini" },
      labelAt: 44,
      label: "Gemini API Key 直连 + 原生搜索与 95% 缓存",
      badge: "新增 Gemini 模式",
    },
    {
      kind: "sim",
      frames: 90,
      fontSize: 28,
      title: "CLAUDE_CODE_USE_OPENAI=1 claude — ~/work",
      footer: { text: "openaiEditTools: \"apply_patch\" · 单次补丁联动增删改 · 逐文件走 Claude 权限与 Hook", color: "success" },
      steps: [
        { at: 4, type: "prompt", text: "修复 OAuth 401 单次刷新重试，补单测并删掉旧兼容层" },
        { at: 16, type: "spinner", verb: "Patching", until: 26 },
        { at: 26, type: "tool", name: "Update", args: "src/services/apps/oauth.ts", color: "success" },
        { at: 30, type: "result", text: "Added 2 lines, removed 1 line", color: "text" },
        { at: 34, type: "diff", lineNo: 41, sign: "-", code: "return await fetchConnector(token)" },
        { at: 37, type: "diff", lineNo: 41, sign: "+", code: "return await fetchWithSingleRefresh(token)" },
        { at: 40, type: "diff", lineNo: 42, sign: "+", code: "recordCodexAppToolSuccess(connectorId)" },
        { at: 48, type: "tool", name: "Write", args: "src/services/apps/oauth.test.ts", color: "success" },
        { at: 52, type: "result", text: "Added 24 lines", color: "success", highlight: true },
        { at: 60, type: "tool", name: "Delete", args: "src/services/apps/legacyAuth.ts", color: "success" },
        { at: 64, type: "result", text: "Deleted file", color: "inactive" },
      ],
      labelAt: 46,
      label: "apply_patch 一次补丁联动增删改 + 原生 Diff",
      badge: "OpenAI 默认编辑工具",
    },
    {
      kind: "sim",
      frames: 90,
      fontSize: 28,
      title: "CLAUDE_CODE_USE_OPENAI=1 claude — ~/work",
      footer: { text: "ChatGPT 已连应用自动投影至 /plugin · shared codex_apps MCP · 托管 Skill 按需加载", color: "suggestion" },
      steps: [
        { at: 4, type: "prompt", text: "/plugin" },
        { at: 16, type: "codex-apps-pane", moveAt: 38, toggleAt: 48 },
      ],
      inputPreview: { at: 56, text: "@codex-app:github 审查当前仓库 PR" },
      labelAt: 42,
      label: "/plugin 原生管理 Codex Apps + @codex-app 直调",
      badge: "免配 MCP · 只读探活",
    },
    {
      kind: "sim",
      frames: 90,
      fontSize: 28,
      title: "CLAUDE_CODE_USE_OPENAI=1 claude — ~/sec-audit",
      footer: { text: "Responses API 自动附带 access_programs: {\"cyber\": \"daybreak_red\"} · 写入 settings.json", color: "warning" },
      steps: [
        { at: 3, type: "prompt", text: "/daybreak" },
        { at: 13, type: "result", text: "Daybreak is off; standard access program selected. Usage: /daybreak [blue|red|off]", color: "inactive" },
        { at: 24, type: "prompt", text: "/daybreak blue" },
        { at: 35, type: "result", text: "Daybreak set to blue", color: "suggestion", highlight: true },
        { at: 44, type: "prompt", text: "/daybreak red" },
        { at: 55, type: "result", text: "Daybreak set to red", color: "error", highlight: true },
        { at: 64, type: "prompt", text: "/daybreak" },
        { at: 74, type: "result", text: "Current Daybreak program: red. Usage: /daybreak [blue|red|off]", color: "warning", highlight: true },
      ],
      labelAt: 46,
      label: "/daybreak [blue|red|off] 红蓝队网络安全档位",
      badge: "Responses API 原生透传",
    },
  ],
};

export const memoryCompactChapter: Omit<ChapterProps, "index"> = {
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
        { at: 4, type: "prompt", text: "/autocompact 400k" },
        { at: 20, type: "result", text: "1M 旗舰默认 400k 甜点区 (100k–1M 八档) · Codex 模式只留原话", color: "success" },
        { at: 38, type: "prompt", text: "/effort ultracode" },
        { at: 54, type: "result", text: "Effort: ultracode · Workflow 子代理突破全局并发上限", color: "suggestion", highlight: true },
        { at: 72, type: "done", verb: "Churned", seconds: 2 },
      ],
      labelAt: 50,
      label: "400k 甜点区自动压缩 · Codex 模式 · ultracode 并发解封",
      badge: "Fork 独占",
    },
  ],
};

export const CHAPTER_2_FRAMES = chapterFrames(openaiChapter.shots);
export const CHAPTER_3_FRAMES = chapterFrames(memoryCompactChapter.shots);

export const RELEASE_DURATION =
  HOOK_FRAMES +
  INTRO_FRAMES +
  DESKTOP_FRAMES +
  CHAPTER_2_FRAMES +
  CHAPTER_3_FRAMES +
  BENCHMARK_FRAMES +
  CUSTOM_FRAMES +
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
      <Series.Sequence name="Chapter 2 Multi-Model Providers" durationInFrames={CHAPTER_2_FRAMES}>
        <Chapter index={2} {...openaiChapter} />
      </Series.Sequence>
      <Series.Sequence name="Chapter 3 Memory & Compaction" durationInFrames={CHAPTER_3_FRAMES}>
        <Chapter index={3} {...memoryCompactChapter} />
      </Series.Sequence>
      <Series.Sequence name="Chapter 4 Gateway & Benchmark" durationInFrames={BENCHMARK_FRAMES}>
        <BenchmarkScene />
      </Series.Sequence>
      <Series.Sequence name="Chapter 5 Deep Customization" durationInFrames={CUSTOM_FRAMES}>
        <CustomScene />
      </Series.Sequence>
      <Series.Sequence name="Chapter 6 Ecosystem" durationInFrames={MODS_FRAMES}>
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
