import { AbsoluteFill, Easing, Interactive, interpolate, Series, useCurrentFrame } from "remotion";
import { Sfx } from "../Sfx";
import { clamp, theme } from "../theme";

const rows = [
  { topic: "隐私问卷", oldWay: "弹窗调研 + /feedback 上传", newWay: "彻底移除 /feedback 与问卷" },
  { topic: "第三方网关", oldWay: "仍向 Anthropic 拉配置和资料", newWay: "自动切断一切 1P 探测请求" },
  { topic: "设备身份", oldWay: "设备指纹长期固定写入", newWay: "claude reset-identity 一键重置" },
  { topic: "不可重试报错", oldWay: "400 / 404 直接退出任务", newWay: "--fallback-model 自动兜底续跑" },
  { topic: "插件热更新", oldWay: "改配置必须手动 /reload-plugins", newWay: "关闭菜单或改源码自动重载" },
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
      <div style={{ display: "flex", alignItems: "center", gap: 44, fontSize: 132, fontWeight: 900 }}>
        <span style={{ color: theme.muted, translate: interpolate(frame, [0, 10], ["-300px 0px", "0px 0px"], settle) }}>默认痛点</span>
        <span style={{ fontFamily: theme.mono, fontSize: 84, color: theme.accent, scale: interpolate(frame, [4, 12], [3, 1], { ...settle, output: "perceptual-scale" }) }}>VS</span>
        <span style={{ color: theme.accent, textShadow: `0 0 50px ${theme.accent}`, translate: interpolate(frame, [0, 10], ["300px 0px", "0px 0px"], settle) }}>2.1.299</span>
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
      <div style={{ position: "relative", marginTop: 34, fontSize: 52, color: theme.muted, opacity: interpolate(frame, [8, 14], [1, 0.35], clamp) }}>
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
          fontSize: 82,
          fontWeight: 900,
          textAlign: "center",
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
