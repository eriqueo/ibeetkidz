// Pure WebAudio buffer processing, cache-key derivation, and iOS audio-session
// helpers extracted from `tone-sound-port.ts` (zero Tone.js imports).
import { createRng } from "../core/rng.ts";
import { getBuiltin, type DrumKind } from "../core/sound-catalog.ts";
import { MAX_LOOP_BEATS, type Clip, type EffectDescriptor } from "../core/types.ts";

/** 20ms — long enough that a frame's RMS is a stable level reading, short enough
 *  that a syllable lands inside a handful of frames. */
const FRAME_SEC = 0.02;

/** Target level for a normalized take: ~-22 dBFS RMS, inside the range broadcast
 *  speech sits at. */
const TARGET_RMS = 0.08;
/** Below this the limiter is perfectly transparent; only peaks above it round off. */
const LIMIT_KNEE = 0.7;
/** A uniform take quieter than this (~-34 dBFS) is an empty room, not a held
 *  note, so it is left exactly as recorded. */
const UNIFORM_SIGNAL_FLOOR = 0.02;

export const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** "Make it crazy" -> a deterministic random stack seeded from `amount`. */
export function expandCrazy(amount: number): EffectDescriptor[] {
  const rng = createRng(Math.max(1, Math.floor(amount * 1_000_000)));
  const palette = ["pitchUp", "pitchDown", "robot", "echo", "bitcrush"] as const;
  const count = rng.int(2, 3);
  const out: EffectDescriptor[] = [];
  if (rng.next() < 0.5) out.push({ id: "reverse", amount: 1 });
  for (let i = 0; i < count; i++) {
    out.push({ id: rng.pick(palette), amount: rng.next() });
  }
  return out;
}

/** Peak of a whole buffer, across every channel. */
export function bufferPeak(buf: AudioBuffer): number {
  let peak = 0;
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i] as number);
      if (a > peak) peak = a;
    }
  }
  return peak;
}

/** Estimate the level of the SIGNAL in a take, ignoring the room it was recorded
 *  in. Exported for unit test. */
export function estimateSignalRms(buf: AudioBuffer): { rms: number; hasBursts: boolean } {
  const frameLen = Math.max(1, Math.round(buf.sampleRate * FRAME_SEC));
  const frameCount = Math.floor(buf.length / frameLen);
  if (frameCount < 4) {
    let sumSq = 0;
    let n = 0;
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        const x = data[i] as number;
        sumSq += x * x;
        n++;
      }
    }
    return { rms: n === 0 ? 0 : Math.sqrt(sumSq / n), hasBursts: false };
  }

  const frames = new Float64Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    let sumSq = 0;
    let n = 0;
    const from = f * frameLen;
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = from; i < from + frameLen; i++) {
        const x = data[i] as number;
        sumSq += x * x;
        n++;
      }
    }
    frames[f] = n === 0 ? 0 : Math.sqrt(sumSq / n);
  }

  const sorted = Float64Array.from(frames).sort();
  const median = sorted[Math.floor(frameCount / 2)] as number;
  const gate = Math.max(0.003, 4 * median);

  let sumSq = 0;
  let n = 0;
  for (let f = 0; f < frameCount; f++) {
    const level = frames[f] as number;
    if (level >= gate) {
      sumSq += level * level;
      n++;
    }
  }
  if (n === 0) {
    let all = 0;
    for (let f = 0; f < frameCount; f++) {
      const level = frames[f] as number;
      all += level * level;
    }
    return { rms: Math.sqrt(all / frameCount), hasBursts: false };
  }
  return { rms: Math.sqrt(sumSq / n), hasBursts: true };
}

/** Soft-knee limiter. Linear below `LIMIT_KNEE`, smoothly rounds peaks above. */
export function limit(x: number): number {
  const a = Math.abs(x);
  if (a <= LIMIT_KNEE) return x;
  const over = (a - LIMIT_KNEE) / (1 - LIMIT_KNEE);
  const shaped = LIMIT_KNEE + (1 - LIMIT_KNEE) * Math.tanh(over);
  return x < 0 ? -shaped : shaped;
}

/** Normalize signal energy in place while preserving crest factor and room silence. */
export function normalizeBuffer(buf: AudioBuffer, targetRms = TARGET_RMS): void {
  const peak = bufferPeak(buf);
  if (peak < 1e-4) return;

  const { rms, hasBursts } = estimateSignalRms(buf);
  if (rms < 1e-5) return;
  if (!hasBursts && rms < UNIFORM_SIGNAL_FLOOR) return;

  const gain = Math.min(8, 2.5 / peak, Math.max(1, targetRms / rms));
  if (gain <= 1.0001) {
    if (peak <= LIMIT_KNEE) return;
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < data.length; i++) data[i] = limit(data[i] as number);
    }
    return;
  }
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < data.length; i++) data[i] = limit(gain * (data[i] as number));
  }
}

/** Trim leading and trailing near-silence from a recording for sampled Voice Keys playback. */
export function trimSilence(ctx: AudioContext, buf: AudioBuffer): AudioBuffer {
  const peak = bufferPeak(buf);
  if (peak < 1e-4) return buf;
  const threshold = Math.max(peak * 0.05, 0.01);
  let start = buf.length;
  let end = 0;
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      if (Math.abs(data[i] as number) >= threshold) {
        if (i < start) start = i;
        if (i > end) end = i;
      }
    }
  }
  if (start >= end) return buf;
  const pad = Math.round(buf.sampleRate * 0.005);
  const tail = Math.round(buf.sampleRate * 0.05);
  start = Math.max(0, start - pad);
  end = Math.min(buf.length - 1, end + tail);
  const length = end - start + 1;
  if (length >= buf.length) return buf;
  const out = ctx.createBuffer(buf.numberOfChannels, length, buf.sampleRate);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    out.getChannelData(ch).set(buf.getChannelData(ch).subarray(start, end + 1));
  }
  return out;
}

/** Loop/trim a buffer to exactly `beats` whole beats at `bpm`. */
export function loopToBeats(
  ctx: AudioContext,
  src: AudioBuffer,
  beats: number,
  bpm: number,
): AudioBuffer {
  const safeBeats = Math.min(MAX_LOOP_BEATS, Math.max(1, Math.round(beats)));
  const sr = src.sampleRate;
  const targetLen = Math.max(1, Math.round((safeBeats * (60 / bpm)) * sr));
  const out = ctx.createBuffer(src.numberOfChannels, targetLen, sr);
  for (let ch = 0; ch < src.numberOfChannels; ch++) {
    const inData = src.getChannelData(ch);
    const outData = out.getChannelData(ch);
    const n = inData.length;
    for (let i = 0; i < targetLen; i++) {
      outData[i] = inData[i % n] as number;
    }
  }
  return out;
}

export function reverseBuffer(ctx: AudioContext, src: AudioBuffer): AudioBuffer {
  const out = ctx.createBuffer(
    src.numberOfChannels,
    src.length,
    src.sampleRate,
  );
  for (let ch = 0; ch < src.numberOfChannels; ch++) {
    const inData = src.getChannelData(ch);
    const outData = out.getChannelData(ch);
    for (let i = 0, n = inData.length; i < n; i++) {
      outData[i] = inData[n - 1 - i] as number;
    }
  }
  return out;
}

/** Finite positive BPM, falling back to the 120 BPM transport default. */
export function normalizeBpm(bpm: number): number {
  return Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
}

export function bakeKey(clip: Clip): string {
  const srcKey =
    clip.source.kind === "builtin"
      ? `b:${clip.source.assetId}`
      : clip.source.kind === "recording"
        ? `r:${clip.source.bufferId}`
        : `s:${clip.source.note}`;
  const fx = clip.effects
    .map((e) =>
      e.id === "crazy"
        ? `${e.id}@${Math.max(1, Math.floor(e.amount * 1_000_000))}`
        : `${e.id}@${e.amount.toFixed(3)}`,
    )
    .join(",");
  return `${srcKey}|${fx}`;
}

export function isDerivedKeyForBuffer(key: string, bufferId: string): boolean {
  return key.startsWith(`r:${bufferId}|`);
}

/** Cache key for the beat-snapped copy of `clip` at `bpm`. */
export function loopCacheKey(clip: Clip, bpm: number): string {
  return `${bakeKey(clip)}|loop:${clip.loopBeats}@${normalizeBpm(bpm).toFixed(2)}`;
}

export function preparedClipKey(clip: Clip, bpm: number): string {
  return clip.loopBeats === undefined
    ? bakeKey(clip)
    : loopCacheKey(clip, bpm);
}

/** The DrumKind of a clip if it is a plain built-in drum (no effects, not beat-snapped). */
export function builtinDrumKind(clip: Clip): DrumKind | null {
  if (clip.source.kind !== "builtin") return null;
  if (clip.effects.length > 0 || clip.loopBeats !== undefined) return null;
  const recipe = getBuiltin(clip.source.assetId)?.recipe;
  return recipe?.kind === "drum" ? recipe.drum : null;
}

/** Scale a channel down so its peak sits at `ceil` without boosting quiet audio. */
export function limitPeak(data: Float32Array, ceil: number): void {
  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i] as number);
    if (a > peak) peak = a;
  }
  if (peak <= ceil || peak === 0) return;
  const g = ceil / peak;
  for (let i = 0; i < data.length; i++) data[i] = (data[i] as number) * g;
}

/** Deterministic noise generator (LCG) so synthesized drums are reproducible. */
export function seededNoise(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

/** Set iOS audio session category (`"playback"` vs `"play-and-record"`), no-op where unsupported. */
export function setAudioSession(type: "playback" | "play-and-record"): void {
  const session = (
    navigator as Navigator & { audioSession?: { type: string } }
  ).audioSession;
  if (!session) return;
  try {
    session.type = type;
  } catch {
    // Older/locked-down WebKit exposes a read-only stub — safe to ignore.
  }
}
