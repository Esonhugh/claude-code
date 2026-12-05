import { Fragment } from "react";
import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from "remotion";
import { TURN_COMPLETION_VERBS } from "../../src/constants/turnCompletionVerbs";
import { Sfx } from "./Sfx";
import { clamp, theme } from "./theme";

// Dark theme colors from src/utils/theme.ts and spinner glyphs from src/components/Spinner/utils.ts.
const tui = {
  claude: "rgb(215,119,87)",
  claudeShimmer: "rgb(235,159,127)",
  text: "rgb(255,255,255)",
  inactive: "rgb(153,153,153)",
  subtle: "rgb(80,80,80)",
  success: "rgb(78,186,101)",
  error: "rgb(255,107,128)",
  warning: "rgb(255,193,7)",
  suggestion: "rgb(177,185,249)",
  userMessageBackground: "rgb(55,55,55)",
};

const diffBg = {
  added: "rgb(34,92,43)",
  removed: "rgb(122,41,54)",
};

const highlightRgba: Record<TuiColor, string> = {
  claude: "215,119,87",
  claudeShimmer: "235,159,127",
  text: "255,255,255",
  inactive: "153,153,153",
  subtle: "80,80,80",
  success: "78,186,101",
  error: "255,107,128",
  warning: "255,193,7",
  suggestion: "177,185,249",
  userMessageBackground: "55,55,55",
};

const SPINNER = ["·", "✢", "*", "✶", "✻", "✽"];
const SPINNER_CYCLE = [...SPINNER, ...[...SPINNER].reverse()];

export type TuiColor = keyof typeof tui;
export type SimStep =
  | { at: number; type: "prompt"; text: string }
  | { at: number; type: "spinner"; verb: string; until: number }
  | { at: number; type: "tool"; name: string; args: string; color: TuiColor }
  | { at: number; type: "diff"; lineNo: number; sign: "+" | "-"; code: string }
  | { at: number; type: "codex-apps-pane"; moveAt: number; toggleAt: number }
  | { at: number; type: "result"; text: string; color?: TuiColor; highlight?: boolean }
  | { at: number; type: "line"; text: string; color?: TuiColor; highlight?: boolean }
  | { at: number; type: "done"; verb: (typeof TURN_COMPLETION_VERBS)[number]; seconds: number };

export const TerminalSim: React.FC<{
  steps: SimStep[];
  footer: { text: string; color: TuiColor };
  durationInFrames?: number;
  title?: string;
  fontSize?: number;
  inputPreview?: { at: number; text: string };
}> = ({ steps, footer, durationInFrames = 120, title = "claude — ~/work", fontSize = 34, inputPreview }) => {
  const frame = useCurrentFrame();
  const visible = steps.filter((s) => frame >= s.at && !(s.type === "spinner" && frame >= s.until));
  const lines = visible.length;

  const renderInputPreview = () => {
    if (!inputPreview || frame < inputPreview.at) return null;
    const shown = inputPreview.text.slice(0, Math.round(interpolate(frame - inputPreview.at, [0, 16], [0, inputPreview.text.length], clamp)));
    const mentionMatch = shown.match(/^(@codex-app:\S*)(.*)$/);
    if (mentionMatch) {
      return (
        <>
          <span style={{ color: tui.suggestion, fontWeight: 700 }}>{mentionMatch[1]}</span>
          <span>{mentionMatch[2]}</span>
        </>
      );
    }
    return <span>{shown}</span>;
  };

  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center" }}>
      {steps.map((s, i) =>
        s.type === "prompt" ? (
          <Sfx key={i} name="tick" at={s.at} volume={0.4} />
        ) : (s.type === "result" || s.type === "line") && s.highlight ? (
          <Sfx key={i} name="impact" at={s.at} volume={0.65} />
        ) : s.type === "tool" ? (
          <Sfx key={i} name="tick" at={s.at} volume={0.5} />
        ) : s.type === "codex-apps-pane" ? (
          <Fragment key={i}>
            <Sfx name="tick" at={s.at} volume={0.5} />
            <Sfx name="tick" at={s.moveAt} volume={0.45} />
            <Sfx name="impact" at={s.toggleAt} volume={0.6} />
          </Fragment>
        ) : null,
      )}
      {inputPreview ? <Sfx name="tick" at={inputPreview.at} volume={0.45} /> : null}
      <div
        style={{
          width: 1560,
          borderRadius: 20,
          overflow: "hidden",
          backgroundColor: "rgba(24,24,24,0.96)",
          border: `2px solid ${theme.border}`,
          boxShadow: "0 50px 160px rgba(0,0,0,0.8), 0 0 60px rgba(217,119,87,0.25)",
          fontFamily: theme.mono,
          fontSize,
          lineHeight: 1.48,
          color: tui.text,
          rotate: `${interpolate(frame, [0, durationInFrames], [-1.2, 0], clamp)}deg`,
          scale: interpolate(frame, [0, 12], [0.92, 1], { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) }),
          translate: `0px ${-Math.min(54, Math.max(0, lines - 5) * 12)}px`,
        }}
      >
        <div style={{ height: 46, display: "flex", alignItems: "center", gap: 12, padding: "0 20px", backgroundColor: "#262523" }}>
          {["#ff5f57", "#febc2e", "#28c840"].map((c) => (
            <div key={c} style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: c }} />
          ))}
          <span style={{ marginLeft: 16, fontSize: 24, color: tui.inactive }}>{title}</span>
        </div>
        <div style={{ padding: "24px 40px", minHeight: 470 }}>
          {visible.map((s, i) => (
            <SimLine key={i} step={s} frame={frame} />
          ))}
        </div>
        <div style={{ borderTop: `2px solid ${tui.subtle}`, padding: "10px 40px" }}>
          <span style={{ color: tui.inactive }}>❯ </span>
          {renderInputPreview()}
          <span style={{ color: tui.text, opacity: Math.floor(frame / 15) % 2 === 0 ? 1 : 0 }}>▋</span>
        </div>
        <div style={{ borderTop: `2px solid ${tui.subtle}`, padding: "6px 52px 16px", fontSize: 26, color: tui[footer.color] }}>{footer.text}</div>
      </div>
    </AbsoluteFill>
  );
};

const SimLine: React.FC<{ step: SimStep; frame: number }> = ({ step, frame }) => {
  const local = frame - step.at;
  const appear = { opacity: interpolate(local, [0, 4], [0, 1], clamp), translate: `${interpolate(local, [0, 6], [-24, 0], clamp)}px 0px` };

  switch (step.type) {
    case "prompt": {
      const shown = step.text.slice(0, Math.round(interpolate(local, [0, 14], [0, step.text.length], clamp)));
      return (
        <div style={{ margin: "6px 0 14px", padding: "2px 12px", backgroundColor: tui.userMessageBackground, display: "inline-block" }}>
          <span style={{ color: tui.inactive }}>❯ </span>
          {shown}
        </div>
      );
    }
    case "spinner": {
      const glyph = SPINNER_CYCLE[Math.floor(frame / 3) % SPINNER_CYCLE.length];
      const sweep = (frame * 0.6) % (step.verb.length + 6);
      return (
        <div style={{ color: tui.claude }}>
          {glyph}{" "}
          {[...`${step.verb}…`].map((c, i) => (
            <span key={i} style={{ color: Math.abs(i - sweep) < 2 ? tui.claudeShimmer : tui.claude }}>
              {c}
            </span>
          ))}
          <span style={{ color: tui.inactive }}> ({Math.floor(local / 30) + 1}s · esc to interrupt)</span>
        </div>
      );
    }
    case "tool":
      return (
        <div style={{ ...appear, marginTop: 10 }}>
          <span style={{ color: tui[step.color] }}>● </span>
          <b>{step.name}</b>({step.args})
        </div>
      );
    case "diff":
      return (
        <div
          style={{
            ...appear,
            marginLeft: 56,
            marginTop: 2,
            padding: "1px 14px",
            borderRadius: 4,
            backgroundColor: step.sign === "+" ? diffBg.added : diffBg.removed,
            fontSize: 24,
            lineHeight: 1.36,
            whiteSpace: "pre",
            display: "flex",
            alignItems: "center",
          }}
        >
          <span style={{ display: "inline-block", width: 48, textAlign: "right", color: tui.inactive, marginRight: 14 }}>
            {step.lineNo}
          </span>
          <span style={{ fontWeight: 700, color: step.sign === "+" ? tui.success : tui.error, marginRight: 12 }}>{step.sign}</span>
          <span>{step.code}</span>
        </div>
      );
    case "codex-apps-pane": {
      const selectedRow = frame >= step.moveAt ? 3 : 0;
      const linearEnabled = frame >= step.toggleAt;
      const toggleGlow = linearEnabled ? interpolate(frame - step.toggleAt, [0, 4, 26], [0, 1, 0.45], clamp) : 0;
      const apps = [
        { name: "GitHub", favorite: true, enabled: true, statusGlyph: "✓", statusColor: tui.success, usability: "ready", isLinear: false },
        { name: "Gmail", favorite: false, enabled: true, statusGlyph: "✓", statusColor: tui.success, usability: "ready", isLinear: false },
        { name: "Google Drive", favorite: false, enabled: true, statusGlyph: "→", statusColor: tui.suggestion, usability: "checking now", isLinear: false },
        { name: "Linear", favorite: false, enabled: linearEnabled, statusGlyph: "◯", statusColor: tui.inactive, usability: "not yet verified", isLinear: true },
      ];

      return (
        <div style={{ ...appear, marginTop: 8, borderTop: `2px solid ${tui.suggestion}`, paddingTop: 10, fontSize: 24, lineHeight: 1.42 }}>
          <div style={{ display: "flex", gap: 24, alignItems: "center" }}>
            <span style={{ color: tui.suggestion, fontWeight: 700 }}>Plugins</span>
            <span style={{ color: tui.text }}>Discover</span>
            <span style={{ color: tui.text }}>Installed</span>
            <span style={{ color: tui.text }}>Marketplaces</span>
            <span style={{ backgroundColor: tui.suggestion, color: "#141414", fontWeight: 700, padding: "0 12px" }}>Codex Apps</span>
            <span style={{ color: tui.text }}>Errors</span>
          </div>
          <div style={{ marginTop: 10, padding: "3px 14px", border: `1px solid ${tui.subtle}`, borderRadius: 6, color: tui.inactive, fontSize: 22 }}>
            ⌕ Search…
          </div>
          {apps.map((app, i) => {
            const isSelected = i === selectedRow;
            const showFavoriteHeader = i === 0;
            const showAppsHeader = i === 1;
            const dimOpacity = isSelected ? 1 : 0.72;
            const enableHighlight = app.isLinear && linearEnabled;
            return (
              <Fragment key={app.name}>
                {showFavoriteHeader && (
                  <div style={{ marginTop: 8, paddingLeft: 24, color: tui.inactive, fontSize: 21 }}>Favorite</div>
                )}
                {showAppsHeader && (
                  <div style={{ marginTop: 6, paddingLeft: 24, color: tui.inactive, fontSize: 21 }}>Codex Apps</div>
                )}
                <div style={{ display: "flex", alignItems: "center", color: isSelected ? tui.suggestion : tui.text }}>
                  <span style={{ whiteSpace: "pre" }}>{isSelected ? "❯ " : "  "}</span>
                  <span style={{ color: isSelected ? tui.suggestion : tui.text }}>{app.name}</span>
                  {app.favorite && <span style={{ color: tui.warning, marginLeft: 8 }}>★</span>}
                  <span style={{ marginLeft: 10, backgroundColor: tui.userMessageBackground, padding: "0 8px", color: tui.text, opacity: dimOpacity }}>
                    Codex App
                  </span>
                  <span style={{ marginLeft: 10, color: isSelected ? tui.text : tui.inactive }}>
                    {"· "}
                    <span
                      style={{
                        padding: enableHighlight ? "1px 8px" : undefined,
                        borderRadius: 6,
                        backgroundColor: enableHighlight ? `rgba(78,186,101,${0.25 * toggleGlow})` : undefined,
                        boxShadow: enableHighlight ? `0 0 ${24 * toggleGlow}px rgba(78,186,101,${toggleGlow})` : undefined,
                      }}
                    >
                      <span style={{ color: app.enabled ? tui.success : tui.inactive }}>{app.enabled ? "✓" : "◯"}</span>{" "}
                      <span>{app.enabled ? "enabled" : "disabled"}</span>
                    </span>
                  </span>
                  <span style={{ marginLeft: 10, color: isSelected ? tui.text : tui.inactive }}>
                    {"· "}
                    <span style={{ color: app.statusColor }}>{app.statusGlyph}</span> {app.usability}
                  </span>
                </div>
              </Fragment>
            );
          })}
          <div style={{ marginTop: 10, paddingLeft: 12, color: tui.inactive, fontSize: 19 }}>
            Status comes from successful read-only calls; write actions are never used as health checks.
          </div>
          <div style={{ marginTop: 4, paddingLeft: 12, color: tui.inactive, fontStyle: "italic", fontSize: 20 }}>
            type to search · Space to toggle · Enter for details · Esc to back
          </div>
        </div>
      );
    }
    case "result": {
      const rgb = highlightRgba[step.color ?? "success"];
      const glow = step.highlight ? interpolate(local, [0, 4, 30], [0, 1, 0.55], clamp) : 0;
      return (
        <div style={{ ...appear, paddingLeft: 36, color: tui[step.color ?? "inactive"] }}>
          ⎿{"  "}
          <span
            style={{
              padding: step.highlight ? "2px 10px" : undefined,
              borderRadius: 6,
              backgroundColor: glow ? `rgba(${rgb},${0.22 * glow})` : undefined,
              boxShadow: glow ? `0 0 ${28 * glow}px rgba(${rgb},${glow})` : undefined,
            }}
          >
            {step.text}
          </span>
        </div>
      );
    }
    case "line": {
      const rgb = highlightRgba[step.color ?? "suggestion"];
      const glow = step.highlight ? interpolate(local, [0, 4, 30], [0, 1, 0.55], clamp) : 0;
      return (
        <div style={{ ...appear, marginTop: 10, color: tui[step.color ?? "text"] }}>
          <span
            style={{
              padding: step.highlight ? "2px 10px" : undefined,
              borderRadius: 6,
              backgroundColor: glow ? `rgba(${rgb},${0.22 * glow})` : undefined,
              boxShadow: glow ? `0 0 ${28 * glow}px rgba(${rgb},${glow})` : undefined,
            }}
          >
            {step.text}
          </span>
        </div>
      );
    }
    case "done":
      return (
        <div style={{ ...appear, marginTop: 10, color: tui.inactive }}>
          ✻ {step.verb} for {step.seconds}s
        </div>
      );
  }
};
