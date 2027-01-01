import { AbsoluteFill, Easing, Img, Interactive, interpolate, Series, staticFile, useCurrentFrame } from "remotion";
import { Sfx } from "../Sfx";
import { clamp, theme } from "../theme";
import { RELEASE_VERSION } from "../version";
import { Caption, QUESTION_FRAMES, Question, Shot } from "./Chapter";

export const DESKTOP_FRAMES = QUESTION_FRAMES + 60 + 60 + 60;

const settle = { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) };

const WindowShell: React.FC<{ dark: boolean }> = ({ dark }) => {
  const bg = dark ? theme.panelDark : theme.panelLight;
  const sidebar = dark ? "#161412" : "#f0eee6";
  const card = dark ? "#282521" : "#ffffff";
  const fg = dark ? theme.text : theme.textDark;
  const muted = dark ? theme.muted : "#6b665d";
  const border = dark ? "rgba(217,119,87,0.3)" : "rgba(217,119,87,0.28)";

  return (
    <div
      style={{
        width: 1420,
        height: 640,
        borderRadius: 24,
        overflow: "hidden",
        backgroundColor: bg,
        border: `2px solid ${border}`,
        color: fg,
        fontFamily: theme.sans,
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div
        style={{
          height: 58,
          backgroundColor: sidebar,
          borderBottom: `1px solid ${border}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 24px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div style={{ display: "flex", gap: 10 }}>
            <div style={{ width: 15, height: 15, borderRadius: 8, backgroundColor: "#ff5f57" }} />
            <div style={{ width: 15, height: 15, borderRadius: 8, backgroundColor: "#febc2e" }} />
            <div style={{ width: 15, height: 15, borderRadius: 8, backgroundColor: "#28c840" }} />
          </div>
          <Img src={staticFile("desktop-build/icon.svg")} style={{ width: 30, height: 30, borderRadius: 7, marginLeft: 12 }} />
          <span style={{ fontWeight: 700, fontSize: 22 }}>EsonClaw Desktop</span>
          <span style={{ fontFamily: theme.mono, fontSize: 18, color: muted }}>claude-app://app</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div
            style={{
              padding: "4px 14px",
              borderRadius: 999,
              border: `1.5px solid ${theme.green}`,
              color: theme.green,
              fontFamily: theme.mono,
              fontSize: 18,
            }}
          >
            ● 0 TCP 端口监听
          </div>
          <div
            style={{
              padding: "4px 14px",
              borderRadius: 999,
              border: `1.5px solid ${theme.accent}`,
              color: theme.accent,
              fontFamily: theme.mono,
              fontSize: 18,
            }}
          >
            {dark ? "Clay Dark" : "Clay Light"}
          </div>
        </div>
      </div>

      <div style={{ flex: 1, display: "flex" }}>
        <div
          style={{
            width: 300,
            backgroundColor: sidebar,
            borderRight: `1px solid ${border}`,
            padding: 24,
            display: "flex",
            flexDirection: "column",
            gap: 14,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <Img src={staticFile("desktop-build/icon.svg")} style={{ width: 42, height: 42, borderRadius: 10 }} />
            <div>
              <div style={{ fontWeight: 900, fontSize: 22 }}>EsonClaw</div>
              <div style={{ fontFamily: theme.mono, fontSize: 15, color: muted }}>v{RELEASE_VERSION} · desktop</div>
            </div>
          </div>
          <div
            style={{
              marginTop: 10,
              padding: "10px 14px",
              borderRadius: 10,
              backgroundColor: card,
              border: `1px solid ${border}`,
              fontFamily: theme.mono,
              fontSize: 18,
              color: theme.accent,
            }}
          >
            + 新会话
          </div>
          {["定时任务", "自定义扩展", "3 作用域 /config", "MCP App 侧栏"].map((item) => (
            <div key={item} style={{ padding: "8px 12px", fontSize: 20, color: muted }}>
              {item}
            </div>
          ))}
        </div>

        <div style={{ flex: 1, padding: "40px 56px", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
          <div>
            <div style={{ fontFamily: theme.mono, fontSize: 22, color: theme.accent, letterSpacing: 2 }}>
              ELECTRON + STDIO SIDECAR
            </div>
            <div style={{ marginTop: 10, fontSize: 48, fontWeight: 900 }}>
              原生窗口 · 无端口安全管道
            </div>
            <div style={{ marginTop: 18, fontSize: 26, color: muted }}>
              窗口标题栏与滚动条跟随网页外观实时切换，Win / macOS / Linux 一步打包
            </div>
          </div>

          <div style={{ display: "flex", gap: 20 }}>
            {[
              { title: "claude web --stdio", sub: "JSON 行走 stdin/stdout，退出自动回收" },
              { title: "make desktop", sub: "NSIS / DMG / AppImage / DEB 全平台" },
              { title: "自定义桌面图标", sub: "~/.claude/desktop/icon.png" },
            ].map((pill) => (
              <div
                key={pill.title}
                style={{
                  flex: 1,
                  padding: "20px 22px",
                  borderRadius: 16,
                  backgroundColor: card,
                  border: `1.5px solid ${border}`,
                }}
              >
                <div style={{ fontFamily: theme.mono, fontSize: 22, fontWeight: 700, color: theme.accent }}>{pill.title}</div>
                <div style={{ marginTop: 8, fontSize: 20, color: muted }}>{pill.sub}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

const DesktopWindowShot: React.FC = () => {
  const frame = useCurrentFrame();
  const wipe = interpolate(frame, [14, 38], [0, 100], { ...clamp, easing: Easing.bezier(0.65, 0, 0.35, 1) });

  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center" }}>
      <Sfx name="whoosh" volume={0.5} />
      <Sfx name="whoosh" at={14} volume={0.45} />
      <Sfx name="impact" at={38} volume={0.45} />
      <Interactive.Div
        name="Electron Window"
        style={{
          position: "relative",
          width: 1420,
          height: 640,
          marginBottom: 90,
          borderRadius: 24,
          boxShadow: "0 45px 140px rgba(0,0,0,0.85), 0 0 60px rgba(217,119,87,0.22)",
          scale: interpolate(frame, [0, 10], [0.92, 1], { ...settle, output: "perceptual-scale" }),
          opacity: interpolate(frame, [0, 6], [0, 1], clamp),
        }}
      >
        <div style={{ position: "absolute", inset: 0 }}>
          <WindowShell dark={false} />
        </div>
        <div style={{ position: "absolute", inset: 0, clipPath: `inset(0 ${100 - wipe}% 0 0)` }}>
          <WindowShell dark />
        </div>
        {wipe > 0 && wipe < 100 ? (
          <div
            style={{
              position: "absolute",
              left: `${wipe}%`,
              top: -18,
              width: 8,
              height: 676,
              backgroundColor: "white",
              boxShadow: `0 0 36px 8px ${theme.accent}`,
            }}
          />
        ) : null}
      </Interactive.Div>
      <Caption label="claude web --stdio · 0 TCP 端口原生桌面端" badge="官方无桌面端" at={10} />
    </AbsoluteFill>
  );
};

const profiles = [
  {
    name: "CLI 终端",
    tag: "主命令行",
    path: "~/.claude/settings.json",
    note: "独立保存网关、API Key 与日常配置",
    color: theme.cyan,
    delay: 0,
  },
  {
    name: "Claude Web",
    tag: "浏览器端",
    path: "~/.claude/web/settings.json",
    note: "网页修改 base URL 不再覆盖终端",
    color: theme.accent,
    delay: 6,
  },
  {
    name: "Desktop 应用",
    tag: "桌面端",
    path: "~/.claude/desktop/settings.json",
    note: "自带备份目录 backups/，互不串用",
    color: theme.green,
    delay: 12,
  },
];

const IsolationCardsShot: React.FC = () => {
  const frame = useCurrentFrame();

  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", fontFamily: theme.sans, color: theme.text }}>
      <Sfx name="tick" at={0} volume={0.6} />
      <Sfx name="tick" at={6} volume={0.6} />
      <Sfx name="tick" at={12} volume={0.6} />
      <Sfx name="impact" at={18} volume={0.5} />
      <div style={{ display: "flex", gap: 30, padding: "0 90px", marginBottom: 90, width: "100%", justifyContent: "center" }}>
        {profiles.map((p) => {
          const local = frame - p.delay;
          return (
            <Interactive.Div
              key={p.name}
              name={p.name}
              style={{
                width: 540,
                padding: "38px 32px",
                borderRadius: 24,
                backgroundColor: theme.panel,
                border: `2px solid ${p.color}`,
                boxShadow: "0 30px 90px rgba(0,0,0,0.65)",
                opacity: interpolate(local, [0, 8], [0, 1], clamp),
                translate: interpolate(local, [0, 10], ["0px 60px", "0px 0px"], settle),
                scale: interpolate(local, [0, 10], [0.92, 1], { ...settle, output: "perceptual-scale" }),
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: 42, fontWeight: 900, color: p.color }}>{p.name}</span>
                <span
                  style={{
                    padding: "4px 14px",
                    borderRadius: 999,
                    border: `1.5px solid ${p.color}`,
                    fontFamily: theme.mono,
                    fontSize: 22,
                    color: p.color,
                  }}
                >
                  {p.tag}
                </span>
              </div>
              <div
                style={{
                  marginTop: 28,
                  padding: "16px 18px",
                  borderRadius: 12,
                  backgroundColor: "rgba(12,11,10,0.85)",
                  fontFamily: theme.mono,
                  fontSize: 22,
                  color: theme.text,
                  whiteSpace: "nowrap",
                }}
              >
                {p.path}
              </div>
              <div style={{ marginTop: 24, fontSize: 26, color: theme.muted, lineHeight: 1.45 }}>{p.note}</div>
            </Interactive.Div>
          );
        })}
      </div>
      <Caption label="三端配置完全隔离，改网页网关不串终端" badge="CLI · Web · Desktop" at={16} />
    </AbsoluteFill>
  );
};

export const DesktopScene: React.FC = () => (
  <Series>
    <Series.Sequence name="Desktop Question" durationInFrames={QUESTION_FRAMES}>
      <Question index={1} question="官方只有黑框终端？" answer="悬浮多卡工作台 + 零端口桌面端，保存即热重载。" />
    </Series.Sequence>
    <Series.Sequence name="Electron Window" durationInFrames={60}>
      <DesktopWindowShot />
    </Series.Sequence>
    <Series.Sequence name="Config Isolation" durationInFrames={60}>
      <IsolationCardsShot />
    </Series.Sequence>
    <Series.Sequence name="Session Config" durationInFrames={60}>
      <Shot
        kind="image"
        file="web-session-config-dialog.png"
        width={1440}
        height={900}
        focus={{ x: 360, y: 230, w: 720, h: 440 }}
        label="4 分区逐会话配装 + 3 作用域 /config 保存即热重载"
        badge="官方无 Web 端"
      />
    </Series.Sequence>
  </Series>
);
