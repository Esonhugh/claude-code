import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SAMPLE_RATE = 44100;
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(scriptDir, "..", "public", "audio");
fs.mkdirSync(outDir, { recursive: true });

function createRng(seed = 0x12345678) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) / 0xffffffff) * 2 - 1;
  };
}

function writeWav(filename, samples) {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buf = Buffer.allocUnsafe(44 + dataSize);

  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }

  fs.writeFileSync(path.join(outDir, filename), buf);
}

function makeMusic() {
  const LEN = 66;
  const DROP = 6.0;
  const total = LEN * SAMPLE_RATE;
  const out = new Float32Array(total);
  const rand = createRng(0x21299);

  // Chord progression per 4s bar: Am, F, C, G
  const roots = [55.0, 43.65, 65.41, 49.0];
  const triads = [
    [220.0, 261.63, 329.63],
    [174.61, 220.0, 261.63],
    [261.63, 329.63, 392.0],
    [196.0, 246.94, 293.66],
  ];

  // One-pole lowpass for pad (~1800 Hz) & highpass for hat (~6000 Hz)
  const dt = 1 / SAMPLE_RATE;
  const rcLp = 1 / (2 * Math.PI * 1800);
  const alphaLp = dt / (rcLp + dt);
  let padLp = 0;

  const rcHp = 1 / (2 * Math.PI * 6000);
  const alphaHp = rcHp / (rcHp + dt);
  let hatHp = 0;
  let prevNoise = 0;

  for (let i = 0; i < total; i++) {
    const t = i / SAMPLE_RATE;
    const k = Math.floor(t / 4) % 4;
    const root = roots[k];
    const [p1, p2, p3] = triads[k];

    // Warm detuned triad pad throughout
    const padRaw =
      (0.08 + 0.025 * Math.sin(2 * Math.PI * 0.5 * t)) *
      (Math.sin(2 * Math.PI * p1 * t) +
        Math.sin(2 * Math.PI * p2 * t) +
        Math.sin(2 * Math.PI * p3 * t) +
        0.5 * Math.sin(2 * Math.PI * p1 * 1.003 * t));
    padLp += alphaLp * (padRaw - padLp);

    let kick = 0;
    let bass = 0;
    let hat = 0;

    if (t >= DROP) {
      // 120 BPM kick on every 0.5s beat
      const beatMod = t % 0.5;
      kick =
        0.72 *
        Math.sin(2 * Math.PI * (45 * beatMod + 4.8 * (1 - Math.exp(-25 * beatMod)))) *
        Math.exp(-6 * beatMod);

      // Octave pulse bass on 0.25s 8th notes
      const eighthMod = t % 0.25;
      bass = 0.28 * Math.sin(2 * Math.PI * root * 2 * t) * Math.exp(-7 * eighthMod);

      // Offbeat hi-hat at 0.25s offset
      const offMod = (t + 0.25) % 0.5;
      const noise = rand();
      hatHp = alphaHp * (hatHp + noise - prevNoise);
      prevNoise = noise;
      hat = 0.18 * hatHp * Math.exp(-55 * offMod);
    }

    // Fade in 1.5s, fade out last 4s
    let env = 1.0;
    if (t < 1.5) env = t / 1.5;
    else if (t > LEN - 4) env = Math.max(0, (LEN - t) / 4);

    // Soft tanh limiter to keep headroom clean
    const mix = (padLp + kick + bass + hat) * env;
    out[i] = Math.tanh(mix * 0.9);
  }

  writeWav("music.wav", out);
}

function makeWhoosh() {
  const dur = 0.55;
  const total = Math.round(dur * SAMPLE_RATE);
  const out = new Float32Array(total);
  const rand = createRng(0xabc1);

  const dt = 1 / SAMPLE_RATE;
  const alphaHp = 1 / (2 * Math.PI * 400) / (1 / (2 * Math.PI * 400) + dt);
  const alphaLp = dt / (1 / (2 * Math.PI * 4200) + dt);
  let hp = 0;
  let lp = 0;
  let prev = 0;

  for (let i = 0; i < total; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.pow(Math.sin((Math.PI * t) / dur), 2);
    const n = rand();
    hp = alphaHp * (hp + n - prev);
    prev = n;
    lp += alphaLp * (hp - lp);
    out[i] = Math.tanh(lp * env * 1.4);
  }
  writeWav("whoosh.wav", out);
}

function makeImpact() {
  const dur = 1.5;
  const total = Math.round(dur * SAMPLE_RATE);
  const dry = new Float32Array(total);
  const out = new Float32Array(total);
  const rand = createRng(0xbeef);

  const dt = 1 / SAMPLE_RATE;
  const alphaLp = dt / (1 / (2 * Math.PI * 2600) + dt);
  let lp = 0;

  for (let i = 0; i < total; i++) {
    const t = i / SAMPLE_RATE;
    const sub = Math.sin(2 * Math.PI * (42 * t + 3.2 * (1 - Math.exp(-20 * t)))) * Math.exp(-3.2 * t);
    const snap = 0.45 * rand() * Math.exp(-30 * t);
    lp += alphaLp * (sub + snap - lp);
    dry[i] = lp;
  }

  // Subtle 60ms echo tail
  const delaySamples = Math.round(0.06 * SAMPLE_RATE);
  for (let i = 0; i < total; i++) {
    const echo = i >= delaySamples ? dry[i - delaySamples] * 0.32 : 0;
    out[i] = Math.tanh((dry[i] + echo) * 0.85);
  }
  writeWav("impact.wav", out);
}

function makeTick() {
  const dur = 0.06;
  const total = Math.round(dur * SAMPLE_RATE);
  const out = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const t = i / SAMPLE_RATE;
    out[i] = 0.55 * Math.sin(2 * Math.PI * 2200 * t) * Math.exp(-220 * t);
  }
  writeWav("tick.wav", out);
}

function makeDing() {
  const dur = 1.6;
  const total = Math.round(dur * SAMPLE_RATE);
  const dry = new Float32Array(total);
  const out = new Float32Array(total);

  for (let i = 0; i < total; i++) {
    const t = i / SAMPLE_RATE;
    const attack = Math.min(1, t / 0.005);
    dry[i] =
      attack *
      0.48 *
      (Math.sin(2 * Math.PI * 1318.5 * t) + 0.45 * Math.sin(2 * Math.PI * 2637.0 * t)) *
      Math.exp(-3.0 * t);
  }

  const delaySamples = Math.round(0.12 * SAMPLE_RATE);
  for (let i = 0; i < total; i++) {
    const echo = i >= delaySamples ? dry[i - delaySamples] * 0.3 : 0;
    out[i] = Math.tanh(dry[i] + echo);
  }
  writeWav("ding.wav", out);
}

function makeRiser() {
  const dur = 2.0;
  const total = Math.round(dur * SAMPLE_RATE);
  const out = new Float32Array(total);
  const rand = createRng(0xcafe);

  const dt = 1 / SAMPLE_RATE;
  const alphaHp = 1 / (2 * Math.PI * 300) / (1 / (2 * Math.PI * 300) + dt);
  let hp = 0;
  let prev = 0;

  for (let i = 0; i < total; i++) {
    const t = i / SAMPLE_RATE;
    const ramp = t / dur;
    const raw = ramp * (0.28 * rand() + 0.32 * Math.sin(2 * Math.PI * (200 * t + 250 * t * t)));
    hp = alphaHp * (hp + raw - prev);
    prev = raw;
    // Short tail fade to prevent click at end
    const endFade = t > dur - 0.03 ? (dur - t) / 0.03 : 1;
    out[i] = Math.tanh(hp * endFade);
  }
  writeWav("riser.wav", out);
}

makeMusic();
makeWhoosh();
makeImpact();
makeTick();
makeDing();
makeRiser();

const files = fs.readdirSync(outDir).sort();
console.log(`Generated ${files.length} audio files in ${outDir}:`);
for (const file of files) {
  const size = fs.statSync(path.join(outDir, file)).size;
  console.log(`  ${file} (${size} bytes)`);
}
