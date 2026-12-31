import { AbsoluteFill, Img, Interactive, staticFile } from "remotion";
import { Background } from "./Background";
import { Clawd } from "./Clawd";
import { theme } from "./theme";
import { RELEASE_VERSION } from "./version";

const tags = [
  "ChatGPT + Gemini API 直连",
  "Web 配装 + 零端口桌面端",
  "SQLite FTS5 + 30 天回收站",
  "品牌换肤 + Mods 深度定制",
  "多轮实测省 63% Token",
  "直驱 VS Code + 零遥测净身",
];

export const Cover: React.FC = () => (
  <AbsoluteFill name="Cover" style={{ fontFamily: theme.sans, color: theme.text }}>
    <Background />
    <AbsoluteFill style={{ padding: "88px 110px", justifyContent: "space-between" }}>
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
          BEYOND OFFICIAL · v{RELEASE_VERSION}
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 60 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontFamily: theme.mono, fontSize: 36, color: theme.accent, letterSpacing: 6 }}>
            CLI · WEB · ZERO-PORT DESKTOP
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
            EsonClaw <span style={{ color: theme.accent }}>{RELEASE_VERSION}</span>
          </Interactive.Div>
          <div style={{ marginTop: 26, fontSize: 46, fontWeight: 700, color: theme.muted }}>
            官方没有的硬核独占特性 · 终端 / Web / 桌面三栖进化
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

      <div style={{ display: "flex", flexWrap: "wrap", gap: 18 }}>
        {tags.map((t) => (
          <div
            key={t}
            style={{
              padding: "14px 26px",
              borderRadius: 14,
              backgroundColor: theme.panel,
              border: `2px solid ${theme.border}`,
              fontSize: 29,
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
