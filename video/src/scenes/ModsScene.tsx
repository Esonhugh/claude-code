import { AbsoluteFill, Easing, Interactive, interpolate, Series, useCurrentFrame } from "remotion";
import { Sfx } from "../Sfx";
import { clamp, theme } from "../theme";
import { Caption, QUESTION_FRAMES, Question } from "./Chapter";

export const MODS_FRAMES = QUESTION_FRAMES + 120;

const settle = { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) };

const ModsShowcase: React.FC = () => {
  const frame = useCurrentFrame();
  const weatherFill = interpolate(frame, [12, 72], [38, 76], clamp);
  const diffStep = Math.floor(interpolate(frame, [30, 105], [1, 4], clamp));

  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", fontFamily: theme.sans, color: theme.text }}>
      <Sfx name="tick" at={0} volume={0.55} />
      <Sfx name="tick" at={12} volume={0.55} />
      <Sfx name="tick" at={24} volume={0.55} />
      <Sfx name="tick" at={36} volume={0.55} />
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 32,
          width: 1560,
          marginBottom: 96,
        }}
      >
        {/* Card 1: token-weather */}
        <Interactive.Div
          name="Mod token-weather"
          style={{
            padding: "30px 34px",
            borderRadius: 22,
            backgroundColor: theme.panel,
            border: `2px solid ${theme.cyan}`,
            boxShadow: "0 24px 70px rgba(0,0,0,0.65)",
            opacity: interpolate(frame, [0, 8], [0, 1], clamp),
            scale: interpolate(frame, [0, 10], [0.92, 1], { ...settle, output: "perceptual-scale" }),
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontFamily: theme.mono, fontSize: 32, fontWeight: 700, color: theme.cyan }}>token-weather</span>
            <span style={{ fontFamily: theme.mono, fontSize: 20, color: theme.muted }}>examples/mods/</span>
          </div>
          <div style={{ marginTop: 10, fontSize: 26, color: theme.text }}>输入框上方实时预测上下文余量</div>
          <div style={{ marginTop: 20, padding: "14px 18px", borderRadius: 12, backgroundColor: "rgba(12,11,10,0.85)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontFamily: theme.mono, fontSize: 20, color: theme.accent2 }}>
              <span>Context Forecast · 晴转多云</span>
              <span>{Math.round(weatherFill)}%</span>
            </div>
            <div style={{ marginTop: 10, height: 12, borderRadius: 6, backgroundColor: "#2c2a26", overflow: "hidden" }}>
              <div style={{ width: `${weatherFill}%`, height: "100%", backgroundColor: theme.cyan }} />
            </div>
          </div>
        </Interactive.Div>

        {/* Card 2: blast-radius */}
        <Interactive.Div
          name="Mod blast-radius"
          style={{
            padding: "30px 34px",
            borderRadius: 22,
            backgroundColor: theme.panel,
            border: `2px solid ${theme.red}`,
            boxShadow: "0 24px 70px rgba(0,0,0,0.65)",
            opacity: interpolate(frame - 12, [0, 8], [0, 1], clamp),
            scale: interpolate(frame - 12, [0, 10], [0.92, 1], { ...settle, output: "perceptual-scale" }),
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontFamily: theme.mono, fontSize: 32, fontWeight: 700, color: theme.red }}>blast-radius</span>
            <span style={{ fontFamily: theme.mono, fontSize: 20, color: theme.red }}>HOLD · 2.1.329</span>
          </div>
          <div style={{ marginTop: 10, fontSize: 26, color: theme.text }}>拦截高危 Bash 命令并预览影响半径</div>
          <div style={{ marginTop: 20, padding: "14px 18px", borderRadius: 12, backgroundColor: "rgba(12,11,10,0.85)", fontFamily: theme.mono, fontSize: 20 }}>
            <div style={{ color: theme.red }}>● Bash(rm -rf dist/ && git clean -fdx)</div>
            <div style={{ marginTop: 8, display: "flex", gap: 12 }}>
              <span style={{ padding: "2px 12px", borderRadius: 6, backgroundColor: "rgba(143,214,148,0.2)", color: theme.green }}>Proceed</span>
              <span style={{ padding: "2px 12px", borderRadius: 6, backgroundColor: "rgba(255,107,128,0.2)", color: theme.red }}>Cancel</span>
            </div>
          </div>
        </Interactive.Div>

        {/* Card 3: replay-theater */}
        <Interactive.Div
          name="Mod replay-theater"
          style={{
            padding: "30px 34px",
            borderRadius: 22,
            backgroundColor: theme.panel,
            border: `2px solid ${theme.purple}`,
            boxShadow: "0 24px 70px rgba(0,0,0,0.65)",
            opacity: interpolate(frame - 24, [0, 8], [0, 1], clamp),
            scale: interpolate(frame - 24, [0, 10], [0.92, 1], { ...settle, output: "perceptual-scale" }),
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontFamily: theme.mono, fontSize: 32, fontWeight: 700, color: theme.purple }}>replay-theater</span>
            <span style={{ fontFamily: theme.mono, fontSize: 20, color: theme.purple }}>Step {diffStep} / 4</span>
          </div>
          <div style={{ marginTop: 10, fontSize: 26, color: theme.text }}>逐帧回放上一轮 Edit / Write 的每一处 Diff</div>
          <div style={{ marginTop: 20, padding: "14px 18px", borderRadius: 12, backgroundColor: "rgba(12,11,10,0.85)", fontFamily: theme.mono, fontSize: 20 }}>
            <div style={{ color: theme.muted }}>src/server/session.ts</div>
            <div style={{ marginTop: 6, color: theme.green }}>+ enabledPlugins: mergedConfig</div>
          </div>
        </Interactive.Div>

        {/* Card 4: Mods 2.1.329 runtime */}
        <Interactive.Div
          name="Mod Runtime 2.1.329"
          style={{
            padding: "30px 34px",
            borderRadius: 22,
            backgroundColor: theme.panel,
            border: `2px solid ${theme.accent}`,
            boxShadow: "0 24px 70px rgba(0,0,0,0.65)",
            opacity: interpolate(frame - 36, [0, 8], [0, 1], clamp),
            scale: interpolate(frame - 36, [0, 10], [0.92, 1], { ...settle, output: "perceptual-scale" }),
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontFamily: theme.mono, fontSize: 32, fontWeight: 700, color: theme.accent }}>Mods Runtime</span>
            <span style={{ fontFamily: theme.mono, fontSize: 20, color: theme.green }}>Hot Reload</span>
          </div>
          <div style={{ marginTop: 10, fontSize: 26, color: theme.text }}>WASM 沙箱 + 动态主题 + 保存即热重载</div>
          <div style={{ marginTop: 20, padding: "14px 18px", borderRadius: 12, backgroundColor: "rgba(12,11,10,0.85)", fontFamily: theme.mono, fontSize: 20, color: theme.accent2 }}>
            <div>$.wasm.compile() · theme.set() · $.store</div>
            <div style={{ marginTop: 6, color: theme.green }}>reloaded (1 hook: tool.call)</div>
          </div>
        </Interactive.Div>
      </div>
      <Caption label="一个 TS / WASM 文件，定制你的专属界面" badge="Mods · examples/mods/" at={24} />
    </AbsoluteFill>
  );
};

export const ModsScene: React.FC = () => (
  <Series>
    <Series.Sequence name="Mods Question" durationInFrames={QUESTION_FRAMES}>
      <Question index={5} question="想给终端加自己的超能力？" answer="WASM、动态换肤、热重载，保存即生效。" />
    </Series.Sequence>
    <Series.Sequence name="Mods Showcase" durationInFrames={120}>
      <ModsShowcase />
    </Series.Sequence>
  </Series>
);
