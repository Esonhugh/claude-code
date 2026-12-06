import { AbsoluteFill, Img, interpolate, Series, staticFile, useCurrentFrame } from "remotion";
import { Sfx } from "../Sfx";
import { clamp, theme } from "../theme";

const items = [
  { name: "API Key 看 /usage", desc: "打破订阅专属限制，API Key 与网关照查花费", shot: "usage-and-cost-usage.png" },
  { name: "纯前端看 PPTX", desc: "claude web 免装 LibreOffice 预览幻灯片并批注", shot: "web-ui-preview.png" },
  { name: "/skill-doctor", desc: "一键揪出从没用过却白占提示词的冗余 Skill", shot: "skills-doctor.png" },
  { name: "自主 /goal", desc: "设定完成判据，未达标自动续跑直到测试全绿", shot: "goal-achieved.png" },
  { name: "Direct Connect", desc: "claude server + cc:// 远端执行、本机审批", shot: "direct-connect-done.png" },
  { name: "SSH 零凭据落盘", desc: "claude ssh 远端干活，API Key 永不离开本机", shot: "ssh-remote-run.png" },
  { name: "跨网关 /advisor", desc: "快模型干活请教强模型把关，OpenAI、Gemini 与网关通吃", shot: "openai-provider-model.png" },
  { name: "可读 TS/TSX 源码", desc: "完整恢复源码树 + 二次开发文档，自由构建魔改", shot: "keybindings-vim-file.png" },
];

export const MORE_HEADER_FRAMES = 30;
export const MORE_ITEM_FRAMES = 15;
export const MORE_FRAMES = MORE_HEADER_FRAMES + items.length * MORE_ITEM_FRAMES;

const Header: React.FC = () => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", fontFamily: theme.sans, color: theme.text }}>
      <Sfx name="riser" volume={0.5} />
      <div style={{ fontSize: 138, fontWeight: 900, scale: interpolate(frame, [0, 30], [0.9, 1.15], clamp), opacity: interpolate(frame, [0, 4], [0, 1], clamp) }}>
        还有<span style={{ color: theme.accent, textShadow: `0 0 40px ${theme.accent}` }}>独占绝活</span>。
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
          position: "relative",
          fontSize: 124,
          fontWeight: 900,
          textAlign: "center",
          whiteSpace: "nowrap",
          scale: interpolate(frame, [0, 5], [1.35, 1], { ...clamp, output: "perceptual-scale" }),
          textShadow: `${split}px 0 0 rgba(111,211,230,0.8), ${-split}px 0 0 rgba(217,119,87,0.9), 0 8px 40px rgba(0,0,0,0.9)`,
        }}
      >
        {name}
      </div>
      <div
        style={{
          position: "relative",
          marginTop: 22,
          fontSize: 46,
          textAlign: "center",
          color: theme.accent2,
          opacity: interpolate(frame, [3, 6], [0, 1], clamp),
        }}
      >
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
