import { AbsoluteFill, Easing, Img, Interactive, interpolate, Series, staticFile, useCurrentFrame } from "remotion";
import { Sfx } from "../Sfx";
import { SimStep, TerminalSim, TuiColor } from "../TerminalSim";
import { clamp, theme } from "../theme";

export type Focus = { x: number; y: number; w: number; h: number };
export type ImageShot = { kind: "image"; file: string; after?: string; width: number; height: number; focus: Focus; label: string; badge: string };
export type SimShot = {
  kind: "sim";
  steps: SimStep[];
  footer: { text: string; color: TuiColor };
  labelAt: number;
  label: string;
  badge: string;
  frames?: number;
  title?: string;
  fontSize?: number;
  inputPreview?: { at: number; text: string };
};
export type ChapterShot = ImageShot | SimShot;
export type ChapterProps = { index: number; question: string; answer: string; shots: ChapterShot[] };

export const QUESTION_FRAMES = 45;
export const SHOT_FRAMES = 60;
export const SIM_FRAMES = 120;
const shotFrames = (s: ChapterShot) => (s.kind === "sim" ? (s.frames ?? SIM_FRAMES) : SHOT_FRAMES);
export const chapterFrames = (shots: ChapterShot[]) => QUESTION_FRAMES + shots.reduce((n, s) => n + shotFrames(s), 0);

const W = 1920;
const H = 1080;
const settle = { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) };

export const Question: React.FC<{ index: number; question: string; answer: string }> = ({ index, question, answer }) => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", fontFamily: theme.sans, color: theme.text, padding: "0 100px" }}>
      <Sfx name="impact" volume={0.5} />
      <Sfx name="tick" at={15} />
      <div style={{ fontFamily: theme.mono, fontSize: 40, letterSpacing: 10, color: theme.accent }}>CHAPTER {String(index).padStart(2, "0")}</div>
      <Interactive.Div
        name="Question"
        style={{
          marginTop: 18,
          fontSize: 88,
          fontWeight: 900,
          textAlign: "center",
          whiteSpace: "nowrap",
          scale: interpolate(frame, [0, 8], [1.5, 1], { ...settle, output: "perceptual-scale" }),
          opacity: interpolate(frame, [0, 3], [0, 1], clamp),
        }}
      >
        {question}
      </Interactive.Div>
      <Interactive.Div
        name="Answer"
        style={{
          marginTop: 26,
          padding: "10px 34px",
          fontSize: 56,
          fontWeight: 900,
          textAlign: "center",
          whiteSpace: "nowrap",
          color: theme.bg,
          backgroundColor: theme.accent,
          boxShadow: `0 0 50px ${theme.accent}`,
          rotate: "-1.5deg",
          opacity: frame >= 15 ? 1 : 0,
          scale: interpolate(frame, [15, 22], [1.6, 1], { ...settle, output: "perceptual-scale" }),
        }}
      >
        {answer}
      </Interactive.Div>
    </AbsoluteFill>
  );
};

export const Shot: React.FC<ImageShot> = ({ file, after, width, height, focus, label, badge }) => {
  const frame = useCurrentFrame();
  const push = interpolate(frame, [10, 26], [0, 1], { ...clamp, easing: Easing.bezier(0.65, 0, 0.35, 1) });
  const k0 = Math.min(1740 / width, 860 / height);
  const k1 = Math.min(1480 / focus.w, 540 / focus.h, 2.8);
  const drift = interpolate(frame, [26, SHOT_FRAMES], [1, 1.05], clamp);
  const enter = interpolate(frame, [0, 8], [1.2, 1], settle);
  const k = (k0 + (k1 - k0) * push) * drift * enter;
  const cx = width / 2 + (focus.x + focus.w / 2 - width / 2) * push;
  const cy = height / 2 + (focus.y + focus.h / 2 - height / 2) * push;
  const left = W / 2 - cx * k;
  const top = H * 0.43 - cy * k;
  const lock = interpolate(frame, [24, 30], [0, 1], clamp);
  const pad = 14;
  const exit = interpolate(frame, [SHOT_FRAMES - 6, SHOT_FRAMES], [0, 1], clamp);
  const sweep = interpolate(frame, [32, 42], [0, 100], { ...clamp, easing: Easing.bezier(0.65, 0, 0.35, 1) });

  return (
    <AbsoluteFill
      style={{
        overflow: "hidden",
        fontFamily: theme.sans,
        color: theme.text,
        filter: `blur(${interpolate(frame, [0, 6], [14, 0], clamp) + exit * 16}px)`,
        opacity: 1 - exit * 0.6,
      }}
    >
      <Sfx name="whoosh" volume={0.5} />
      <Sfx name="impact" at={24} volume={0.45} />
      {[file, after].map((f, i) =>
        f ? (
          <Img
            key={f}
            src={staticFile(`shots/${f}`)}
            style={{
              position: "absolute",
              left,
              top,
              width: width * k,
              height: i === 1 ? "auto" : height * k,
              borderRadius: 12,
              boxShadow: "0 40px 140px rgba(0,0,0,0.8)",
              imageRendering: k > 2 ? "pixelated" : "auto",
              clipPath: i === 1 ? `inset(0 ${100 - sweep}% 0 0)` : undefined,
            }}
          />
        ) : null,
      )}
      {after && sweep > 0 && sweep < 100 ? (
        <div
          style={{
            position: "absolute",
            left: left + (width * k * sweep) / 100 - 4,
            top: top - 40,
            width: 8,
            height: height * k + 80,
            backgroundColor: "white",
            boxShadow: `0 0 40px 10px ${theme.accent}`,
          }}
        />
      ) : null}
      {after ? <Sfx name="whoosh" at={32} /> : null}
      <div
        style={{
          position: "absolute",
          left: left + (focus.x - pad) * k,
          top: top + (focus.y - pad) * k,
          width: (focus.w + pad * 2) * k,
          height: (focus.h + pad * 2) * k,
          borderRadius: 14,
          border: `5px solid ${theme.accent}`,
          boxShadow: `0 0 0 4000px rgba(0,0,0,${0.62 * lock}), 0 0 ${40 + 20 * Math.sin(frame / 3)}px ${theme.accent}`,
          opacity: lock,
        }}
      />
      <Caption label={label} badge={badge} at={24} />
    </AbsoluteFill>
  );
};

export const Caption: React.FC<{ label: string; badge: string; at: number }> = ({ label, badge, at }) => {
  const frame = useCurrentFrame();
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        padding: "110px 80px 68px",
        background: "linear-gradient(transparent, rgba(8,8,8,0.94) 55%)",
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        gap: 28,
        fontFamily: theme.sans,
        color: theme.text,
        opacity: interpolate(frame, [at, at + 6], [0, 1], clamp),
      }}
    >
      <Interactive.Div
        name="Label"
        style={{
          fontFamily: theme.sans,
          color: theme.text,
          fontSize: 54,
          fontWeight: 900,
          whiteSpace: "nowrap",
          textShadow: "0 6px 30px rgba(0,0,0,0.9)",
          scale: interpolate(frame, [at, at + 8], [1.35, 1], { ...settle, output: "perceptual-scale" }),
        }}
      >
        {label}
      </Interactive.Div>
      <div
        style={{
          padding: "8px 24px",
          borderRadius: 999,
          border: `2px solid ${theme.cyan}`,
          backgroundColor: "rgba(12,11,10,0.85)",
          color: theme.cyan,
          fontFamily: theme.mono,
          fontSize: 28,
          whiteSpace: "nowrap",
        }}
      >
        {badge}
      </div>
    </div>
  );
};

const Sim: React.FC<SimShot> = ({ steps, footer, labelAt, label, badge, frames, title, fontSize, inputPreview }) => {
  const frame = useCurrentFrame();
  const dur = frames ?? SIM_FRAMES;
  return (
    <AbsoluteFill style={{ fontFamily: theme.sans, color: theme.text, top: -64, scale: interpolate(frame, [0, dur], [1, 1.04], clamp) }}>
      <Sfx name="whoosh" volume={0.5} />
      <TerminalSim steps={steps} footer={footer} durationInFrames={dur} title={title} fontSize={fontSize} inputPreview={inputPreview} />
      <AbsoluteFill style={{ top: 64 }}>
        <Caption label={label} badge={badge} at={labelAt} />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export const Chapter: React.FC<ChapterProps> = ({ index, question, answer, shots }) => (
  <Series>
    <Series.Sequence name="Question" durationInFrames={QUESTION_FRAMES}>
      <Question index={index} question={question} answer={answer} />
    </Series.Sequence>
    {shots.map((s) => (
      <Series.Sequence key={s.label} name={`Shot ${s.label}`} durationInFrames={shotFrames(s)}>
        {s.kind === "sim" ? <Sim {...s} /> : <Shot {...s} />}
      </Series.Sequence>
    ))}
  </Series>
);
