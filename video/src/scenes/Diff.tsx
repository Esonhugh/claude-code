import { AbsoluteFill, Easing, Interactive, interpolate, Series, useCurrentFrame } from "remotion";
import { Sfx } from "../Sfx";
import { clamp, theme } from "../theme";

const rows = [
  { topic: "模型与账号", oldWay: "官方：锁死 Claude 与云厂商", newWay: "ChatGPT、Gemini、OpenAI 与网关全通" },
  { topic: "交互形态", oldWay: "官方：仅有终端命令行", newWay: "Web 项目看板 + Electron 零端口桌面端" },
  { topic: "隐私与净身", oldWay: "官方：默认遥测 + 问卷 + /feedback", newWay: "零遥测删问卷 + reset-identity 换标识" },
  { topic: "记忆系统", oldWay: "官方：受云端开关控制、纯文件读写", newWay: "默认全开 + SQLite FTS5 + 30 天回收站" },
  { topic: "多轮开销", oldWay: "官方：6 轮 TUI 消耗 640k tokens", newWay: "实测仅 235k tokens，直省 63% 上下文" },
  { topic: "定制与扩展", oldWay: "官方：固定品牌界面、Vim 无选区模式", newWay: "全套品牌换肤 + Vim 选区 + 94 API Mods" },
];

export const HEADING_FRAMES = 30;
export const ROW_FRAMES = 30;
export const DIFF_FRAMES = HEADING_FRAMES + rows.length * ROW_FRAMES;

const settle = { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) };

const Heading: React.FC = () => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", fontFamily: theme.sans, color: theme.text }}>
      <Sfx name="impact" volume={0.6} />
      <div style={{ display: "flex", alignItems: "center", gap: 44, fontSize: 124, fontWeight: 900 }}>
        <span style={{ color: theme.muted, translate: interpolate(frame, [0, 10], ["-300px 0px", "0px 0px"], settle) }}>官方限制</span>
        <span style={{ fontFamily: theme.mono, fontSize: 80, color: theme.accent, scale: interpolate(frame, [4, 12], [3, 1], { ...settle, output: "perceptual-scale" }) }}>VS</span>
        <span style={{ color: theme.accent, textShadow: `0 0 50px ${theme.accent}`, translate: interpolate(frame, [0, 10], ["300px 0px", "0px 0px"], settle) }}>EsonClaw</span>
      </div>
    </AbsoluteFill>
  );
};

const Row: React.FC<(typeof rows)[number] & { index: number }> = ({ topic, oldWay, newWay, index }) => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", fontFamily: theme.sans, color: theme.text, padding: "0 100px" }}>
      <Sfx name="tick" />
      <Sfx name="whoosh" at={10} volume={0.4} />
      <div style={{ fontFamily: theme.mono, fontSize: 36, color: theme.accent, letterSpacing: 8 }}>
        {String(index + 1).padStart(2, "0")} / {String(rows.length).padStart(2, "0")}
      </div>
      <div style={{ marginTop: 8, fontSize: 64, fontWeight: 700 }}>{topic}</div>
      <div style={{ position: "relative", marginTop: 34, fontSize: 48, color: theme.muted, opacity: interpolate(frame, [8, 14], [1, 0.35], clamp) }}>
        {oldWay}
        <div
          style={{
            position: "absolute",
            left: -10,
            top: "52%",
            height: 6,
            backgroundColor: theme.muted,
            width: `calc(${interpolate(frame, [4, 10], [0, 100], clamp)}% + 20px)`,
          }}
        />
      </div>
      <Interactive.Div
        name="Upgrade"
        style={{
          marginTop: 28,
          fontSize: 70,
          fontWeight: 900,
          textAlign: "center",
          whiteSpace: "nowrap",
          color: theme.green,
          textShadow: "0 0 40px rgba(143,214,148,0.6)",
          opacity: frame >= 10 ? 1 : 0,
          scale: interpolate(frame, [10, 17], [1.5, 1], { ...settle, output: "perceptual-scale" }),
        }}
      >
        <span style={{ fontFamily: theme.symbols }}>✓</span> {newWay}
      </Interactive.Div>
    </AbsoluteFill>
  );
};

export const Diff: React.FC = () => (
  <Series>
    <Series.Sequence name="VS" durationInFrames={HEADING_FRAMES}>
      <Heading />
    </Series.Sequence>
    {rows.map((r, i) => (
      <Series.Sequence key={r.topic} name={`Row ${r.topic}`} durationInFrames={ROW_FRAMES}>
        <Row {...r} index={i} />
      </Series.Sequence>
    ))}
  </Series>
);
