import { AbsoluteFill, Img, interpolate, Series, staticFile, useCurrentFrame } from "remotion";
import { Sfx } from "../Sfx";
import { clamp, theme } from "../theme";

const items = [
  { name: "plugin init", desc: "一行生成 skills / hooks / mcp 插件脚手架", shot: "plugins-marketplace-add.png" },
  { name: "archive 插件源", desc: "HTTPS + SHA256 + headersHelper 防篡改", shot: "plugins-marketplace-discover.png" },
  { name: "plugin details", desc: "精确统计每个组件的常驻与按需 Token 成本", shot: "plugins-marketplace-details.png" },
  { name: "PreToolUse defer", desc: "-p / SDK 挂起高危工具，人工批准后继续", shot: "hooks-run.png" },
  { name: "Refusal 自动续跑", desc: "安全拦截触发后自动补齐工具并重试一次", shot: "request-resilience-fallback.png" },
  { name: "终端原生通知", desc: "Hook 返回 terminalSequence 驱动标题与进度条", shot: "terminal-status-done.png" },
  { name: "Web 工作区文件", desc: "侧栏只读浏览项目文件，自动过滤敏感密钥", shot: "web-ui-preview.png" },
  { name: "深色页白底打印", desc: "深色模式下打印自动切换白底浅色 Mermaid 图", shot: "web-tour-dark.png" },
];

export const MORE_HEADER_FRAMES = 30;
export const MORE_ITEM_FRAMES = 15;
export const MORE_FRAMES = MORE_HEADER_FRAMES + items.length * MORE_ITEM_FRAMES;

const Header: React.FC = () => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", fontFamily: theme.sans, color: theme.text }}>
      <Sfx name="riser" volume={0.5} />
      <div style={{ fontSize: 150, fontWeight: 900, scale: interpolate(frame, [0, 30], [0.9, 1.15], clamp), opacity: interpolate(frame, [0, 4], [0, 1], clamp) }}>
        不止<span style={{ color: theme.accent, textShadow: `0 0 40px ${theme.accent}` }}>这些</span>。
      </div>
    </AbsoluteFill>
  );
};

const Item: React.FC<(typeof items)[number] & { index: number }> = ({ name, desc, shot, index }) => {
  const frame = useCurrentFrame();
  const split = interpolate(frame, [0, 6], [14, 0], clamp);
  return (
    <AbsoluteFill style={{ overflow: "hidden", fontFamily: theme.sans, color: theme.text, justifyContent: "center", alignItems: "center", padding: "0 100px" }}>
      <Sfx name="tick" volume={0.7} />
      <Img
        src={staticFile(`shots/${shot}`)}
        style={{
          position: "absolute",
          width: "100%",
          height: "100%",
          objectFit: "cover",
          objectPosition: "top left",
          opacity: 0.36,
          scale: interpolate(frame, [0, MORE_ITEM_FRAMES], [1.45, 1.65], clamp),
          rotate: `${index % 2 === 0 ? -3 : 3}deg`,
          filter: "blur(2px)",
        }}
      />
      <AbsoluteFill style={{ background: "radial-gradient(ellipse at center, rgba(12,11,10,0.52), rgba(12,11,10,0.92) 72%)" }} />
      <div style={{ position: "absolute", top: 90, left: 120, fontFamily: theme.mono, fontSize: 48, color: theme.accent }}>
        +{String(index + 1).padStart(2, "0")}
      </div>
      <div
        style={{
          fontSize: 132,
          fontWeight: 900,
          textAlign: "center",
          scale: interpolate(frame, [0, 5], [1.35, 1], { ...clamp, output: "perceptual-scale" }),
          textShadow: `${split}px 0 0 rgba(111,211,230,0.8), ${-split}px 0 0 rgba(217,119,87,0.9), 0 8px 40px rgba(0,0,0,0.9)`,
        }}
      >
        {name}
      </div>
      <div style={{ marginTop: 22, fontSize: 48, textAlign: "center", color: theme.accent2, opacity: interpolate(frame, [3, 6], [0, 1], clamp) }}>
        {desc}
      </div>
    </AbsoluteFill>
  );
};

export const More: React.FC = () => (
  <Series>
    <Series.Sequence name="More header" durationInFrames={MORE_HEADER_FRAMES}>
      <Header />
    </Series.Sequence>
    {items.map((it, i) => (
      <Series.Sequence key={it.name} name={`More ${it.name}`} durationInFrames={MORE_ITEM_FRAMES}>
        <Item {...it} index={i} />
      </Series.Sequence>
    ))}
  </Series>
);
