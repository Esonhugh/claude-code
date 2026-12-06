import { AbsoluteFill, Easing, Interactive, interpolate, Series, useCurrentFrame } from "remotion";
import { Sfx } from "../Sfx";
import { clamp, theme } from "../theme";
import { Caption, QUESTION_FRAMES, Question, Shot } from "./Chapter";

export const BENCHMARK_FRAMES = QUESTION_FRAMES + 60 + 120;

const settle = { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) };

const metrics = [
  {
    title: "TUI 6 轮交互总 Token",
    officialLabel: "官方 Claude Code · 640k",
    forkLabel: "EsonClaw · 235k",
    forkPct: 36.7,
    pill: "省 63% · 官方是 2.7 倍",
    color: theme.green,
    delay: 6,
  },
  {
    title: "3 Subagents 多代理开销",
    officialLabel: "官方 Claude Code · 3.7x 单代理",
    forkLabel: "EsonClaw · 2.8x 单代理",
    forkPct: 75.7,
    pill: "多代理更省上下文",
    color: theme.cyan,
    delay: 18,
  },
  {
    title: "每任务平均 API 等价花费",
    officialLabel: "官方 Claude 订阅 · $0.088",
    forkLabel: "Claude $0.078 (-12%) · ChatGPT $0.050",
    forkPct: 68.0,
    pill: "双账号成本全面领先",
    color: theme.accent,
    delay: 30,
  },
];

const BenchmarkBars: React.FC = () => {
  const frame = useCurrentFrame();

  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", fontFamily: theme.sans, color: theme.text }}>
      <Sfx name="tick" at={6} volume={0.55} />
      <Sfx name="tick" at={18} volume={0.55} />
      <Sfx name="tick" at={30} volume={0.55} />
      <Sfx name="impact" at={48} volume={0.5} />
      <Interactive.Div
        name="Benchmark Card"
        style={{
          width: 1540,
          marginBottom: 96,
          padding: "36px 44px",
          borderRadius: 26,
          backgroundColor: theme.panel,
          border: `2px solid ${theme.border}`,
          boxShadow: "0 36px 110px rgba(0,0,0,0.75)",
          display: "flex",
          flexDirection: "column",
          gap: 26,
          opacity: interpolate(frame, [0, 8], [0, 1], clamp),
          scale: interpolate(frame, [0, 12], [0.94, 1], { ...settle, output: "perceptual-scale" }),
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: `1px solid ${theme.border}`, paddingBottom: 18 }}>
          <div style={{ fontSize: 34, fontWeight: 900, color: theme.text }}>
            真实任务实测对比 <span style={{ color: theme.muted, fontWeight: 400, fontSize: 26 }}>· 提示词精简 & 1 小时缓存</span>
          </div>
          <div style={{ fontFamily: theme.mono, fontSize: 24, color: theme.cyan }}>
            bench/ 公开基准 · 7 个 CLI × 2,589 次真实模型请求
          </div>
        </div>

        {metrics.map((m) => {
          const local = frame - m.delay;
          const progress = interpolate(local, [0, 26], [0, 1], settle);
          return (
            <div key={m.title} style={{ opacity: interpolate(local, [0, 6], [0, 1], clamp) }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                <span style={{ fontSize: 30, fontWeight: 900 }}>{m.title}</span>
                <span
                  style={{
                    padding: "4px 16px",
                    borderRadius: 999,
                    border: `1.5px solid ${m.color}`,
                    backgroundColor: "rgba(12,11,10,0.75)",
                    fontFamily: theme.mono,
                    fontSize: 22,
                    fontWeight: 700,
                    color: m.color,
                  }}
                >
                  {m.pill}
                </span>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                  <div style={{ width: 92, fontSize: 20, color: theme.muted, fontFamily: theme.mono }}>OFFICIAL</div>
                  <div style={{ flex: 1, height: 24, borderRadius: 8, backgroundColor: "rgba(12,11,10,0.7)", overflow: "hidden", position: "relative" }}>
                    <div style={{ width: `${100 * progress}%`, height: "100%", backgroundColor: "#59554f", borderRadius: 8 }} />
                  </div>
                  <div style={{ width: 390, fontSize: 22, color: theme.muted, fontFamily: theme.mono, textAlign: "right" }}>
                    {m.officialLabel}
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                  <div style={{ width: 92, fontSize: 20, color: m.color, fontFamily: theme.mono, fontWeight: 700 }}>ESONCLAW</div>
                  <div style={{ flex: 1, height: 28, borderRadius: 8, backgroundColor: "rgba(12,11,10,0.7)", overflow: "hidden", position: "relative" }}>
                    <div
                      style={{
                        width: `${m.forkPct * progress}%`,
                        height: "100%",
                        backgroundColor: m.color,
                        borderRadius: 8,
                        boxShadow: `0 0 24px ${m.color}`,
                      }}
                    />
                  </div>
                  <div style={{ width: 390, fontSize: 22, color: m.color, fontFamily: theme.mono, fontWeight: 700, textAlign: "right" }}>
                    {m.forkLabel}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </Interactive.Div>
      <Caption label="真实任务跑分：精简系统提示不丢规则，越聊越省" badge="bench/ 实测数据" at={24} />
    </AbsoluteFill>
  );
};

export const BenchmarkScene: React.FC = () => (
  <Series>
    <Series.Sequence name="Benchmark Question" durationInFrames={QUESTION_FRAMES}>
      <Question index={4} question="换自建网关手敲模型？耗费心里没底？" answer="网关模型自动发现，实测多轮省下 63% Token。" />
    </Series.Sequence>
    <Series.Sequence name="Model Discovery" durationInFrames={60}>
      <Shot
        kind="image"
        file="model-discovery-picker.png"
        width={960}
        height={499}
        focus={{ x: 10, y: 368, w: 660, h: 62 }}
        label="网关模型自动发现 + /model 按 / 实时搜索过滤"
        badge="TUI · Web · Desktop #1716"
      />
    </Series.Sequence>
    <Series.Sequence name="Cache Benchmark Bars" durationInFrames={120}>
      <BenchmarkBars />
    </Series.Sequence>
  </Series>
);
