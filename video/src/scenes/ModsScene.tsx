import { AbsoluteFill, Easing, Interactive, interpolate, Series, useCurrentFrame } from "remotion";
import { Sfx } from "../Sfx";
import { clamp, theme } from "../theme";
import { Caption, QUESTION_FRAMES, Question } from "./Chapter";

export const MODS_FRAMES = QUESTION_FRAMES + 120;

const settle = { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) };

const EcosystemShowcase: React.FC = () => {
  const frame = useCurrentFrame();
  const pulse = 0.5 + 0.5 * Math.sin(frame * 0.25);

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
        <Interactive.Div
          name="VS Code Wrapper"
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
            <span style={{ fontFamily: theme.sans, fontSize: 32, fontWeight: 900, color: theme.cyan }}>VS Code 官方插件接管</span>
            <span style={{ fontFamily: theme.mono, fontSize: 19, color: theme.muted }}>claudeProcessWrapper</span>
          </div>
          <div style={{ marginTop: 10, fontSize: 25, color: theme.text }}>在官方 VS Code 面板直接跑 ChatGPT、Gemini 与网关</div>
          <div style={{ marginTop: 18, padding: "14px 18px", borderRadius: 12, backgroundColor: "rgba(12,11,10,0.85)", fontFamily: theme.mono, fontSize: 20 }}>
            <div style={{ color: theme.cyan }}>claudeProcessWrapper → ./built-claude</div>
            <div style={{ marginTop: 6, color: theme.green }}>/status · /usage · /memory 对话框全亮</div>
          </div>
        </Interactive.Div>

        <Interactive.Div
          name="Unlocked Channels"
          style={{
            padding: "30px 34px",
            borderRadius: 22,
            backgroundColor: theme.panel,
            border: `2px solid ${theme.green}`,
            boxShadow: "0 24px 70px rgba(0,0,0,0.65)",
            opacity: interpolate(frame - 12, [0, 8], [0, 1], clamp),
            scale: interpolate(frame - 12, [0, 10], [0.92, 1], { ...settle, output: "perceptual-scale" }),
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontFamily: theme.sans, fontSize: 32, fontWeight: 900, color: theme.green }}>免登录免灰度 Channels</span>
            <span style={{ fontFamily: theme.mono, fontSize: 19, color: theme.green }}>Telegram · Discord</span>
          </div>
          <div style={{ marginTop: 10, fontSize: 25, color: theme.text }}>不绑 Anthropic 账号，API Key 照样手机远程审批</div>
          <div style={{ marginTop: 18, padding: "14px 18px", borderRadius: 12, backgroundColor: "rgba(12,11,10,0.85)", fontFamily: theme.mono, fontSize: 20 }}>
            <div style={{ color: theme.accent2 }}>--channels telegram · 免官方内测资格</div>
            <div style={{ marginTop: 6, color: theme.green, opacity: 0.7 + 0.3 * pulse }}>● 手机端推送确认 → 一键点 Allow</div>
          </div>
        </Interactive.Div>

        <Interactive.Div
          name="Client Version Spoof"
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
            <span style={{ fontFamily: theme.sans, fontSize: 32, fontWeight: 900, color: theme.purple }}>versionNumber 自由伪装</span>
            <span style={{ fontFamily: theme.mono, fontSize: 19, color: theme.purple }}>settings.json</span>
          </div>
          <div style={{ marginTop: 10, fontSize: 25, color: theme.text }}>一行配置对齐最新客户端协议号，免等重编译</div>
          <div style={{ marginTop: 18, padding: "14px 18px", borderRadius: 12, backgroundColor: "rgba(12,11,10,0.85)", fontFamily: theme.mono, fontSize: 20 }}>
            <div style={{ color: theme.purple }}>ClaudeOAuthClientVersion: "2.1.327"</div>
            <div style={{ marginTop: 6, color: theme.muted }}>CodexVersion: "0.170.0"</div>
          </div>
        </Interactive.Div>

        <Interactive.Div
          name="Private Marketplace and Eval"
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
            <span style={{ fontFamily: theme.sans, fontSize: 32, fontWeight: 900, color: theme.accent }}>纯净市场与插件评测</span>
            <span style={{ fontFamily: theme.mono, fontSize: 19, color: theme.accent2 }}>Marketplace · Eval</span>
          </div>
          <div style={{ marginTop: 10, fontSize: 25, color: theme.text }}>移除官方在线目录绑定，支持团队私有源与离线评测</div>
          <div style={{ marginTop: 18, padding: "14px 18px", borderRadius: 12, backgroundColor: "rgba(12,11,10,0.85)", fontFamily: theme.mono, fontSize: 20 }}>
            <div style={{ color: theme.green }}>✓ 内置 Esonhugh-Marketplace · 私有 Git 源</div>
            <div style={{ marginTop: 6, color: theme.accent2 }}>claude plugin eval ./mod · 本地报告不上传</div>
          </div>
        </Interactive.Div>
      </div>
      <Caption label="保留全部肌肉记忆，打破官方账号与内测围墙" badge="Fork 独占生态" at={24} />
    </AbsoluteFill>
  );
};

export const ModsScene: React.FC = () => (
  <Series>
    <Series.Sequence name="Ecosystem Question" durationInFrames={QUESTION_FRAMES}>
      <Question index={6} question="换掉官方二进制，外围生态全断？" answer="直驱 VS Code 官方插件，免灰度解锁全生态。" />
    </Series.Sequence>
    <Series.Sequence name="Ecosystem Showcase" durationInFrames={120}>
      <EcosystemShowcase />
    </Series.Sequence>
  </Series>
);
