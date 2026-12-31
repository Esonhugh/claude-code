import { AbsoluteFill, Composition, Folder, Still } from "remotion";
import { Background } from "./Background";
import { Cover } from "./Cover";
import {
  CHAPTER_2_FRAMES,
  CHAPTER_3_FRAMES,
  memoryCompactChapter,
  openaiChapter,
  RELEASE_DURATION,
  ReleaseVideo,
} from "./ReleaseVideo";
import { BENCHMARK_FRAMES, BenchmarkScene } from "./scenes/BenchmarkScene";
import { Chapter } from "./scenes/Chapter";
import { CUSTOM_FRAMES, CustomScene } from "./scenes/CustomScene";
import { DESKTOP_FRAMES, DesktopScene } from "./scenes/DesktopScene";
import { DIFF_FRAMES, Diff } from "./scenes/Diff";
import { Hook, HOOK_FRAMES } from "./scenes/Hook";
import { Intro, INTRO_FRAMES } from "./scenes/Intro";
import { MODS_FRAMES, ModsScene } from "./scenes/ModsScene";
import { More, MORE_FRAMES } from "./scenes/More";
import { Outro, OUTRO_FRAMES } from "./scenes/Outro";

import { RELEASE_COVER_ID, RELEASE_ID } from "./version";

const HookStandalone: React.FC = () => (
  <AbsoluteFill>
    <Background />
    <Hook />
  </AbsoluteFill>
);

const IntroStandalone: React.FC = () => (
  <AbsoluteFill>
    <Background />
    <Intro />
  </AbsoluteFill>
);

const DesktopStandalone: React.FC = () => (
  <AbsoluteFill>
    <Background />
    <DesktopScene />
  </AbsoluteFill>
);

const Chapter2Standalone: React.FC = () => (
  <AbsoluteFill>
    <Background />
    <Chapter index={2} {...openaiChapter} />
  </AbsoluteFill>
);

const Chapter3Standalone: React.FC = () => (
  <AbsoluteFill>
    <Background />
    <Chapter index={3} {...memoryCompactChapter} />
  </AbsoluteFill>
);

const BenchmarkStandalone: React.FC = () => (
  <AbsoluteFill>
    <Background />
    <BenchmarkScene />
  </AbsoluteFill>
);

const CustomStandalone: React.FC = () => (
  <AbsoluteFill>
    <Background />
    <CustomScene />
  </AbsoluteFill>
);

const ModsStandalone: React.FC = () => (
  <AbsoluteFill>
    <Background />
    <ModsScene />
  </AbsoluteFill>
);

const MoreStandalone: React.FC = () => (
  <AbsoluteFill>
    <Background />
    <More />
  </AbsoluteFill>
);

const DiffStandalone: React.FC = () => (
  <AbsoluteFill>
    <Background />
    <Diff />
  </AbsoluteFill>
);

const OutroStandalone: React.FC = () => (
  <AbsoluteFill>
    <Background />
    <Outro />
  </AbsoluteFill>
);

export const RemotionRoot: React.FC = () => (
  <>
    <Composition
      id={RELEASE_ID}
      component={ReleaseVideo}
      durationInFrames={RELEASE_DURATION}
      fps={30}
      width={1920}
      height={1080}
    />
    <Still
      id={RELEASE_COVER_ID}
      component={Cover}
      width={1920}
      height={1080}
    />
    <Folder name="Scenes">
      <Composition id="Hook" component={HookStandalone} durationInFrames={HOOK_FRAMES} fps={30} width={1920} height={1080} />
      <Composition id="Intro" component={IntroStandalone} durationInFrames={INTRO_FRAMES} fps={30} width={1920} height={1080} />
      <Composition id="Desktop" component={DesktopStandalone} durationInFrames={DESKTOP_FRAMES} fps={30} width={1920} height={1080} />
      <Composition id="Chapter2OpenAI" component={Chapter2Standalone} durationInFrames={CHAPTER_2_FRAMES} fps={30} width={1920} height={1080} />
      <Composition id="Chapter3Memory" component={Chapter3Standalone} durationInFrames={CHAPTER_3_FRAMES} fps={30} width={1920} height={1080} />
      <Composition id="Benchmark" component={BenchmarkStandalone} durationInFrames={BENCHMARK_FRAMES} fps={30} width={1920} height={1080} />
      <Composition id="Custom" component={CustomStandalone} durationInFrames={CUSTOM_FRAMES} fps={30} width={1920} height={1080} />
      <Composition id="Mods" component={ModsStandalone} durationInFrames={MODS_FRAMES} fps={30} width={1920} height={1080} />
      <Composition id="More" component={MoreStandalone} durationInFrames={MORE_FRAMES} fps={30} width={1920} height={1080} />
      <Composition id="Diff" component={DiffStandalone} durationInFrames={DIFF_FRAMES} fps={30} width={1920} height={1080} />
      <Composition id="Outro" component={OutroStandalone} durationInFrames={OUTRO_FRAMES} fps={30} width={1920} height={1080} />
    </Folder>
  </>
);
