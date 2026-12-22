import { AbsoluteFill, Easing, Img, Interactive, interpolate, Series, staticFile, useCurrentFrame } from "remotion";
import { Sfx } from "../Sfx";
import { clamp, theme } from "../theme";
import { Caption, QUESTION_FRAMES, Question } from "./Chapter";

export const CUSTOM_FRAMES = QUESTION_FRAMES + 75 + 75 + 75;

const settle = { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) };

const brandingItems = [
  {
    key: 'uiName: "Acme Code"',
    desc: "欢迎页、紧凑边框与 Web 标题同步改名",
    color: theme.accent2,
    delay: 0,
  },
  {
    key: "~/.claude/clawd.txt",
    desc: "任意 ASCII 字符画替换左上角吉祥物",
    color: theme.cyan,
    delay: 5,
  },
  {
    key: "~/.claude/{web,desktop}/icon.png",
    desc: "网页 Favicon 与桌面端独立品牌图标",
    color: theme.green,
    delay: 10,
  },
  {
    key: "statusLine + subagentStatusLine",
    desc: "脚本读实时 JSON (含 goal.active) 定制底栏",
    color: theme.purple,
    delay: 15,
  },
];

const BrandingShot: React.FC = () => {
  const frame = useCurrentFrame();
  const wipe = interpolate(frame, [12, 30], [0, 100], { ...clamp, easing: Easing.bezier(0.65, 0, 0.35, 1) });
  const customTitle = frame >= 22;

  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", fontFamily: theme.sans, color: theme.text }}>
      <Sfx name="whoosh" volume={0.5} />
      <Sfx name="whoosh" at={12} volume={0.45} />
      <Sfx name="impact" at={30} volume={0.5} />
      <div
        style={{
          width: 1560,
          height: 610,
          marginBottom: 96,
          display: "flex",
          gap: 32,
          opacity: interpolate(frame, [0, 6], [0, 1], clamp),
          scale: interpolate(frame, [0, 10], [0.94, 1], { ...settle, output: "perceptual-scale" }),
        }}
      >
        <Interactive.Div
          name="Branding Config Panel"
          style={{
            width: 620,
            padding: "28px 30px",
            borderRadius: 22,
            backgroundColor: theme.panel,
            border: `2px solid ${theme.accent}`,
            boxShadow: "0 28px 90px rgba(0,0,0,0.7)",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
          }}
        >
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: 32, fontWeight: 900, color: theme.accent }}>品牌与状态栏换肤</span>
              <span style={{ fontFamily: theme.mono, fontSize: 18, color: theme.muted }}>Branding · StatusLine</span>
            </div>
            <div style={{ marginTop: 8, fontSize: 22, color: theme.text }}>从名称、吉祥物到脚本底栏全程自主定义</div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {brandingItems.map((item) => {
              const local = frame - item.delay;
              return (
                <div
                  key={item.key}
                  style={{
                    padding: "12px 16px",
                    borderRadius: 12,
                    backgroundColor: "rgba(12,11,10,0.86)",
                    border: "1px solid rgba(255,255,255,0.08)",
                    opacity: interpolate(local, [0, 7], [0, 1], clamp),
                    translate: interpolate(local, [0, 9], ["0px 18px", "0px 0px"], settle),
                  }}
                >
                  <div style={{ fontFamily: theme.mono, fontSize: 20, fontWeight: 700, color: item.color }}>{item.key}</div>
                  <div style={{ marginTop: 4, fontSize: 20, color: theme.muted }}>{item.desc}</div>
                </div>
              );
            })}
          </div>
        </Interactive.Div>

        <Interactive.Div
          name="Branding Live Preview"
          style={{
            flex: 1,
            borderRadius: 22,
            overflow: "hidden",
            backgroundColor: "#141414",
            border: `2px solid ${theme.border}`,
            boxShadow: "0 28px 90px rgba(0,0,0,0.75)",
            display: "flex",
            flexDirection: "column",
          }}
        >
          <div
            style={{
              height: 44,
              backgroundColor: "#262523",
              padding: "0 18px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {["#ff5f57", "#febc2e", "#28c840"].map((c) => (
                <div key={c} style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: c }} />
              ))}
              <span style={{ marginLeft: 10, fontFamily: theme.mono, fontSize: 19, color: customTitle ? theme.accent2 : theme.muted }}>
                {customTitle ? "Acme Code — ~/sc · custom branding" : "EsonClaw — ~/sc"}
              </span>
            </div>
            <span style={{ fontFamily: theme.mono, fontSize: 16, color: theme.green }}>TUI · Web · Desktop</span>
          </div>

          <div style={{ flex: 1, padding: "18px 22px", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
            <div>
              <div style={{ fontFamily: theme.mono, fontSize: 17, color: theme.accent2, marginBottom: 6 }}>
                DEFAULT → CUSTOM (~/.claude/clawd.txt + uiName + statusLine)
              </div>
              <div
                style={{
                  position: "relative",
                  width: 860,
                  height: 183,
                  borderRadius: 10,
                  overflow: "hidden",
                  backgroundColor: "#111111",
                  border: "1.5px solid rgba(217,119,87,0.45)",
                }}
              >
                <Img
                  src={staticFile("shots/branding-default.png")}
                  style={{ width: 860, height: 166, objectFit: "cover", objectPosition: "top left", display: "block" }}
                />
                <div style={{ position: "absolute", inset: 0, clipPath: `inset(0 ${100 - wipe}% 0 0)` }}>
                  <Img
                    src={staticFile("shots/branding-custom.png")}
                    style={{ width: 860, height: 183, objectFit: "cover", objectPosition: "top left", display: "block" }}
                  />
                </div>
                {wipe > 0 && wipe < 100 ? (
                  <div
                    style={{
                      position: "absolute",
                      left: `${wipe}%`,
                      top: -10,
                      width: 6,
                      height: 204,
                      backgroundColor: "white",
                      boxShadow: `0 0 28px 6px ${theme.accent}`,
                    }}
                  />
                ) : null}
              </div>
            </div>

            <div style={{ opacity: interpolate(frame, [26, 34], [0, 1], clamp) }}>
              <div style={{ fontFamily: theme.mono, fontSize: 17, color: theme.green, marginBottom: 6 }}>
                LIVE STDIN JSON → goal.active: true → 状态栏实时联动
              </div>
              <div
                style={{
                  position: "relative",
                  width: 860,
                  height: 224,
                  borderRadius: 10,
                  overflow: "hidden",
                  border: `1.5px solid ${theme.green}`,
                  backgroundColor: "#111111",
                }}
              >
                <Img
                  src={staticFile("shots/branding-statusline.png")}
                  style={{ width: 860, height: 431, marginTop: -207, display: "block" }}
                />
              </div>
            </div>
          </div>
        </Interactive.Div>
      </div>
      <Caption label="自定义产品名、ASCII 吉祥物、三端图标与脚本状态栏" badge="Branding 全套换肤" at={18} />
    </AbsoluteFill>
  );
};

const modBadges = [
  { text: "$.ui.open 右侧面板", color: theme.cyan },
  { text: "Backdrop 被动 SVG", color: theme.accent2 },
  { text: "$.wasm.compile 沙箱", color: theme.green },
  { text: "claude plugin test", color: theme.purple },
];

const ModsCustomShot: React.FC = () => {
  const frame = useCurrentFrame();

  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", fontFamily: theme.sans, color: theme.text }}>
      <Sfx name="tick" at={0} volume={0.55} />
      <Sfx name="tick" at={10} volume={0.55} />
      <Sfx name="impact" at={22} volume={0.5} />
      <div
        style={{
          width: 1560,
          height: 610,
          marginBottom: 96,
          display: "flex",
          gap: 32,
          opacity: interpolate(frame, [0, 6], [0, 1], clamp),
          scale: interpolate(frame, [0, 10], [0.94, 1], { ...settle, output: "perceptual-scale" }),
        }}
      >
        <Interactive.Div
          name="Mods Runtime Panel"
          style={{
            width: 600,
            padding: "28px 30px",
            borderRadius: 22,
            backgroundColor: theme.panel,
            border: `2px solid ${theme.purple}`,
            boxShadow: "0 28px 90px rgba(0,0,0,0.7)",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
          }}
        >
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: 32, fontWeight: 900, color: theme.purple }}>Mods 进程内改造</span>
              <span style={{ fontFamily: theme.mono, fontSize: 18, color: theme.purple }}>2.1.352 · 150 Events</span>
            </div>
            <div style={{ marginTop: 10, fontSize: 23, color: theme.text }}>
              单文件 TS/JS 挂入运行时，CLI 与 Web 同步渲染
            </div>
          </div>

          <div
            style={{
              padding: "16px 18px",
              borderRadius: 12,
              backgroundColor: "rgba(12,11,10,0.92)",
              border: "1px solid rgba(177,185,249,0.28)",
              fontFamily: theme.mono,
              fontSize: 18,
              lineHeight: 1.6,
              color: theme.text,
              whiteSpace: "pre",
              opacity: interpolate(frame, [6, 14], [0, 1], clamp),
            }}
          >
            <div>
              <span style={{ color: theme.purple }}>on</span>(<span style={{ color: theme.green }}>"session.start"</span>, ($) =&gt;
            </div>
            <div>
              {"  "}
              <span style={{ color: theme.cyan }}>$.command.register</span>(&#123; name:{" "}
              <span style={{ color: theme.green }}>"hello-mod"</span> &#125;))
            </div>
            <div>
              <span style={{ color: theme.purple }}>on</span>(<span style={{ color: theme.green }}>"tool.call"</span>, &#123; tool:{" "}
              <span style={{ color: theme.green }}>"Bash"</span> &#125;, <span style={{ color: theme.accent2 }}>holdRisky</span>)
            </div>
            <div>
              <span style={{ color: theme.purple }}>on</span>(<span style={{ color: theme.green }}>"ui.render"</span>, &#123; component:{" "}
              <span style={{ color: theme.green }}>"AbovePrompt"</span> &#125;,
            </div>
            <div>
              {"  "}
              <span style={{ color: theme.accent2 }}>renderTokenWeatherBand</span>)
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, opacity: interpolate(frame, [14, 22], [0, 1], clamp) }}>
            {modBadges.map((b) => (
              <div
                key={b.text}
                style={{
                  padding: "10px 14px",
                  borderRadius: 10,
                  backgroundColor: "rgba(12,11,10,0.85)",
                  border: `1.5px solid ${b.color}`,
                  fontFamily: theme.mono,
                  fontSize: 18,
                  fontWeight: 700,
                  color: b.color,
                  textAlign: "center",
                }}
              >
                {b.text}
              </div>
            ))}
          </div>
        </Interactive.Div>

        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 18 }}>
          <Interactive.Div
            name="Blast Radius Side Pane"
            style={{
              flex: 1,
              padding: "14px 18px",
              borderRadius: 18,
              backgroundColor: "#141414",
              border: `2px solid ${theme.accent}`,
              boxShadow: "0 24px 70px rgba(0,0,0,0.7)",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <div style={{ fontFamily: theme.mono, fontSize: 18, color: theme.accent2, marginBottom: 8 }}>
              examples/mods/blast-radius · 拦截 rm -rf 挂起至右侧面板确认
            </div>
            <div style={{ position: "relative", flex: 1, width: "100%", borderRadius: 10, overflow: "hidden", backgroundColor: "#111111" }}>
              <Img
                src={staticFile("shots/mods-hold-pane.png")}
                style={{ width: 888, height: 353, objectFit: "cover", objectPosition: "top left", display: "block" }}
              />
              <div
                style={{
                  position: "absolute",
                  left: 486,
                  top: 4,
                  width: 396,
                  height: 184,
                  borderRadius: 8,
                  border: `2px solid ${theme.accent}`,
                  boxShadow: "0 0 24px rgba(217,119,87,0.45)",
                  opacity: interpolate(frame, [18, 26], [0, 1], clamp),
                }}
              />
            </div>
          </Interactive.Div>

          <Interactive.Div
            name="Token Weather Band"
            style={{
              padding: "14px 18px",
              borderRadius: 18,
              backgroundColor: "#141414",
              border: `2px solid ${theme.cyan}`,
              boxShadow: "0 24px 70px rgba(0,0,0,0.7)",
              opacity: interpolate(frame, [10, 18], [0, 1], clamp),
            }}
          >
            <div style={{ fontFamily: theme.mono, fontSize: 18, color: theme.cyan, marginBottom: 8 }}>
              examples/mods/token-weather · AbovePrompt 绘制上下文天气条
            </div>
            <div style={{ width: 888, height: 156, borderRadius: 10, overflow: "hidden", backgroundColor: "#111111" }}>
              <Img src={staticFile("shots/mods-band.png")} style={{ width: 888, height: 325, marginTop: -169, display: "block" }} />
            </div>
          </Interactive.Div>
        </div>
      </div>
      <Caption label="一个 TS 文件挂入运行时：加命令、画侧栏、挂起危险调用" badge="Mods 2.1.352 · 150 Events" at={18} />
    </AbsoluteFill>
  );
};

const customCards = [
  {
    title: "/keybindings 热重载",
    sub: "~/.claude/keybindings.json",
    desc: "Chat / Global / Scroll 按场景改键，保存立即生效免重启",
    code1: "CSI ? u 自动探活 Kitty 协议",
    code2: "Ctrl+Enter 回合中途立即插话",
    color: theme.accent,
    delay: 6,
  },
  {
    title: "自然语言 Auto 规则",
    sub: "settings.json → autoMode",
    desc: "一句话定制分类器放行、拦截与项目环境背景",
    code1: "/auto-mode-setup 对话生成规则",
    code2: "soft_allow · soft_deny · hard_deny",
    color: theme.green,
    delay: 12,
  },
  {
    title: "技能与界面微调",
    sub: "skills-dir · skillOverrides",
    desc: "目录即插件免安装，按技能裁剪提示词",
    code1: "name-only · user-invocable-only",
    code2: "timeFormat strftime · spellcheck",
    color: theme.purple,
    delay: 18,
  },
];

const WorkflowCustomShot: React.FC = () => {
  const frame = useCurrentFrame();

  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", fontFamily: theme.sans, color: theme.text }}>
      <Sfx name="tick" at={0} volume={0.55} />
      <Sfx name="tick" at={8} volume={0.55} />
      <Sfx name="tick" at={16} volume={0.55} />
      <Sfx name="impact" at={24} volume={0.5} />
      <div style={{ width: 1560, marginBottom: 96, display: "flex", flexDirection: "column", gap: 24 }}>
        <Interactive.Div
          name="Vim Visual Selection"
          style={{
            padding: "20px 28px",
            borderRadius: 22,
            backgroundColor: theme.panel,
            border: `2px solid ${theme.cyan}`,
            boxShadow: "0 24px 70px rgba(0,0,0,0.65)",
            display: "flex",
            alignItems: "center",
            gap: 28,
            opacity: interpolate(frame, [0, 8], [0, 1], clamp),
            scale: interpolate(frame, [0, 10], [0.94, 1], { ...settle, output: "perceptual-scale" }),
          }}
        >
          <div style={{ width: 520 }}>
            <div style={{ fontSize: 31, fontWeight: 900, color: theme.cyan }}>Vim VISUAL 选区 + % 括号跳转</div>
            <div style={{ marginTop: 8, fontSize: 22, color: theme.text }}>补齐缺失的可视化反色选区与配对跳转</div>
            <div style={{ marginTop: 14, display: "flex", flexWrap: "wrap", gap: 10, fontFamily: theme.mono, fontSize: 18 }}>
              {["Esc", "v", "%", "d / c / y", "VISUAL LINE"].map((k) => (
                <span
                  key={k}
                  style={{
                    padding: "4px 12px",
                    borderRadius: 8,
                    backgroundColor: "rgba(12,11,10,0.85)",
                    border: `1.5px solid ${theme.cyan}`,
                    color: theme.cyan,
                    fontWeight: 700,
                  }}
                >
                  {k}
                </span>
              ))}
            </div>
          </div>
          <div
            style={{
              flex: 1,
              borderRadius: 12,
              overflow: "hidden",
              border: "1.5px solid rgba(111,211,230,0.45)",
              backgroundColor: "#141414",
            }}
          >
            <Img
              src={staticFile("shots/keybindings-vim-visual.png")}
              style={{ width: "100%", height: "auto", display: "block" }}
            />
          </div>
        </Interactive.Div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 24 }}>
          {customCards.map((c) => {
            const local = frame - c.delay;
            return (
              <Interactive.Div
                key={c.title}
                name={c.title}
                style={{
                  padding: "24px 26px",
                  borderRadius: 22,
                  backgroundColor: theme.panel,
                  border: `2px solid ${c.color}`,
                  boxShadow: "0 24px 70px rgba(0,0,0,0.65)",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  opacity: interpolate(local, [0, 8], [0, 1], clamp),
                  translate: interpolate(local, [0, 10], ["0px 36px", "0px 0px"], settle),
                  scale: interpolate(local, [0, 10], [0.94, 1], { ...settle, output: "perceptual-scale" }),
                }}
              >
                <div>
                  <div style={{ fontSize: 29, fontWeight: 900, color: c.color }}>{c.title}</div>
                  <div style={{ marginTop: 4, fontFamily: theme.mono, fontSize: 18, color: theme.muted }}>{c.sub}</div>
                  <div style={{ marginTop: 12, fontSize: 22, color: theme.text, lineHeight: 1.4 }}>{c.desc}</div>
                </div>
                <div
                  style={{
                    marginTop: 16,
                    padding: "12px 16px",
                    borderRadius: 12,
                    backgroundColor: "rgba(12,11,10,0.86)",
                    fontFamily: theme.mono,
                    fontSize: 18,
                  }}
                >
                  <div style={{ color: c.color }}>{c.code1}</div>
                  <div style={{ marginTop: 6, color: theme.muted }}>{c.code2}</div>
                </div>
              </Interactive.Div>
            );
          })}
        </div>
      </div>
      <Caption label="键位保存即生效 · Vim VISUAL 选区 · 自然语言定规则" badge="交互与规则全定制" at={18} />
    </AbsoluteFill>
  );
};

export const CustomScene: React.FC = () => (
  <Series>
    <Series.Sequence name="Custom Question" durationInFrames={QUESTION_FRAMES}>
      <Question index={5} question="界面、键位与执行流被官方写死？" answer="品牌皮肤、键位规则到进程内 Mod 全栈定制。" />
    </Series.Sequence>
    <Series.Sequence name="Branding and StatusLine" durationInFrames={75}>
      <BrandingShot />
    </Series.Sequence>
    <Series.Sequence name="Mods Runtime Custom" durationInFrames={75}>
      <ModsCustomShot />
    </Series.Sequence>
    <Series.Sequence name="Keybindings and Rules" durationInFrames={75}>
      <WorkflowCustomShot />
    </Series.Sequence>
  </Series>
);
