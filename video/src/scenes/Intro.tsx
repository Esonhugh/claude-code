import { AbsoluteFill, Easing, Interactive, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { Clawd, clawdFrame, JUMP_WAVE, LOOK_AROUND } from "../Clawd";
import { Sfx } from "../Sfx";
import { clamp, theme } from "../theme";
import { RELEASE_VERSION } from "../version";

export const INTRO_FRAMES = 120;

export const Intro: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const slam = 15;
  const shake = frame >= slam && frame < slam + 10 ? Math.sin(frame * 3) * (slam + 10 - frame) * 2 : 0;
  const split = interpolate(frame, [slam, slam + 0.6 * fps], [18, 0], clamp);
  const pose =
    frame < slam
      ? { pose: "arms-up" as const, offset: 0 }
      : frame < slam + 50
        ? clawdFrame(frame, fps, slam, JUMP_WAVE)
        : clawdFrame(frame, fps, slam + 55, LOOK_AROUND);

  return (
    <AbsoluteFill
      name="Intro"
      style={{ justifyContent: "center", alignItems: "center", fontFamily: theme.sans, color: theme.text, translate: `${shake}px 0px` }}
    >
      <Sfx name="impact" at={slam} />
      <AbsoluteFill
        style={{
          backgroundColor: "white",
          opacity: interpolate(frame, [slam - 1, slam, slam + 6], [0, 0.8, 0], clamp),
        }}
      />
      <Interactive.Div
        name="Clawd"
        style={{
          translate: interpolate(frame, [0, slam], ["0px -700px", "0px 0px"], { ...clamp, easing: Easing.bezier(0.7, 0, 0.84, 0) }),
        }}
      >
        <Clawd cell={28} pose={pose.pose} offset={pose.offset} />
      </Interactive.Div>
      <Interactive.Div
        name="Title"
        style={{
          marginTop: 26,
          fontSize: 136,
          fontWeight: 900,
          letterSpacing: -3,
          opacity: frame >= slam ? 1 : 0,
          scale: interpolate(frame, [slam, slam + 0.4 * fps], [2.6, 1], { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1), output: "perceptual-scale" }),
          textShadow: `${split}px 0 0 rgba(111,211,230,0.8), ${-split}px 0 0 rgba(217,119,87,0.9), 0 0 40px rgba(217,119,87,0.4)`,
        }}
      >
        EsonClaw <span style={{ color: theme.accent }}>{RELEASE_VERSION}</span>
      </Interactive.Div>
      <Interactive.Div
        name="Stamp"
        style={{
          marginTop: -6,
          padding: "6px 28px",
          fontFamily: theme.mono,
          fontWeight: 700,
          fontSize: 38,
          letterSpacing: 6,
          color: theme.bg,
          backgroundColor: theme.accent,
          opacity: frame >= slam + 12 ? 1 : 0,
          rotate: "-3deg",
          scale: interpolate(frame, [slam + 12, slam + 20], [1.8, 1], { ...clamp, output: "perceptual-scale" }),
        }}
      >
        BEYOND OFFICIAL · FORK EXCLUSIVE
      </Interactive.Div>
      <Sfx name="tick" at={slam + 12} />
      <Interactive.Div
        name="Repo"
        style={{
          marginTop: 34,
          fontFamily: theme.mono,
          fontSize: 42,
          color: theme.cyan,
          opacity: interpolate(frame, [slam + 22, slam + 30], [0, 1], clamp),
        }}
      >
        Esonhugh/claude-code
      </Interactive.Div>
      <Interactive.Div
        name="Subtitle"
        style={{
          marginTop: 18,
          fontSize: 44,
          color: theme.muted,
          opacity: interpolate(frame, [slam + 30, slam + 48], [0, 1], clamp),
          translate: interpolate(frame, [slam + 30, slam + 48], ["0px 30px", "0px 0px"], { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) }),
        }}
      >
        官方没有的硬核独占特性 · 可读源码自由魔改
      </Interactive.Div>
    </AbsoluteFill>
  );
};
