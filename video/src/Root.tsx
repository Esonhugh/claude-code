import { AbsoluteFill, Composition, Folder, Still } from "remotion";
import { Background } from "./Background";
import { Cover } from "./Cover";
import { ReleaseVideo } from "./ReleaseVideo";
import { BenchmarkScene } from "./scenes/BenchmarkScene";
import { DesktopScene } from "./scenes/DesktopScene";
import { Diff } from "./scenes/Diff";
import { Hook } from "./scenes/Hook";
import { Intro } from "./scenes/Intro";
import { ModsScene } from "./scenes/ModsScene";
import { More } from "./scenes/More";
import { Outro } from "./scenes/Outro";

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

const BenchmarkStandalone: React.FC = () => (
  <AbsoluteFill>
    <Background />
    <BenchmarkScene />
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
      id="Release299"
      component={ReleaseVideo}
      durationInFrames={1860}
      fps={30}
      width={1920}
      height={1080}
    />
    <Still
      id="Release299Cover"
      component={Cover}
      width={1920}
      height={1080}
    />
    <Folder name="Scenes">
      <Composition id="Hook" component={HookStandalone} durationInFrames={165} fps={30} width={1920} height={1080} />
      <Composition id="Intro" component={IntroStandalone} durationInFrames={120} fps={30} width={1920} height={1080} />
      <Composition id="Desktop" component={DesktopStandalone} durationInFrames={225} fps={30} width={1920} height={1080} />
      <Composition id="Benchmark" component={BenchmarkStandalone} durationInFrames={225} fps={30} width={1920} height={1080} />
      <Composition id="Mods" component={ModsStandalone} durationInFrames={165} fps={30} width={1920} height={1080} />
      <Composition id="More" component={MoreStandalone} durationInFrames={150} fps={30} width={1920} height={1080} />
      <Composition id="Diff" component={DiffStandalone} durationInFrames={180} fps={30} width={1920} height={1080} />
      <Composition id="Outro" component={OutroStandalone} durationInFrames={180} fps={30} width={1920} height={1080} />
    </Folder>
  </>
);
