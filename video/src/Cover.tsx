import { AbsoluteFill, Img, Interactive, staticFile } from "remotion";
import { Background } from "./Background";
import { Clawd } from "./Clawd";
import { theme } from "./theme";

const tags = [
  "Electron 零端口桌面端",
  "Web 会话独立配装",
  "/fork 后台分身",
  "plugin eval 跑分台",
  "WASM & 热重载 Mods",
];

export const Cover: React.FC = () => (
  <AbsoluteFill name="Cover" style={{ fontFamily: theme.sans, color: theme.text }}>
    <Background />
    <AbsoluteFill style={{ padding: "88px 110px", justifyContent: "space-between" }}>
      {/* Top row: Brand + Badge */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 24 }}>
          <Img src={staticFile("desktop-build/icon.svg")} style={{ width: 64, height: 64, borderRadius: 16 }} />
          <div style={{ fontFamily: theme.mono, fontSize: 34, fontWeight: 700, color: theme.cyan }}>
            github.com/Esonhugh/claude-code
          </div>
        </div>
        <div
          style={{
            padding: "10px 30px",
            borderRadius: 999,
            border: `2px solid ${theme.accent}`,
            backgroundColor: "rgba(217,119,87,0.16)",
            fontFamily: theme.mono,
            fontSize: 28,
            fontWeight: 700,
            letterSpacing: 4,
            color: theme.accent2,
          }}
        >
          DEV RELEASE PREVIEW
        </div>
      </div>

      {/* Center hero */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 60 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontFamily: theme.mono, fontSize: 36, color: theme.accent, letterSpacing: 6 }}>
            UNOFFICIAL CLAUDE CODE
          </div>
          <Interactive.Div
            name="Cover Title"
            style={{
              marginTop: 14,
              fontSize: 144,
              fontWeight: 900,
              lineHeight: 1.05,
              letterSpacing: -3,
              textShadow: "0 0 60px rgba(217,119,87,0.45)",
            }}
          >
            EsonClaw <span style={{ color: theme.accent }}>2.1.299</span>
          </Interactive.Div>
          <div style={{ marginTop: 26, fontSize: 48, fontWeight: 700, color: theme.muted }}>
            30+ 项 dev 分支新特性与官方 2.1.337 对齐
          </div>
        </div>

        <div
          style={{
            padding: 44,
            borderRadius: 32,
            backgroundColor: theme.panel,
            border: `2px solid ${theme.border}`,
            boxShadow: "0 40px 120px rgba(0,0,0,0.75), 0 0 80px rgba(217,119,87,0.22)",
          }}
        >
          <Clawd cell={26} pose="arms-up" />
        </div>
      </div>

      {/* Bottom feature pills */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 18 }}>
        {tags.map((t) => (
          <div
            key={t}
            style={{
              padding: "14px 26px",
              borderRadius: 14,
              backgroundColor: theme.panel,
              border: `2px solid ${theme.border}`,
              fontSize: 30,
              fontWeight: 700,
              color: theme.text,
            }}
          >
            <span style={{ color: theme.accent, marginRight: 10 }}>●</span>
            {t}
          </div>
        ))}
      </div>
    </AbsoluteFill>
  </AbsoluteFill>
);
