// SoundPort: the single boundary behind which all DSP / Tone.js lives.
// The core AudioEngine talks only to this interface, so the audio vendor is
// swappable and the core stays unit-testable with a fake implementation.

import type { Clip, EffectDescriptor, ThereminWave } from "../core/types.ts";
import type { InstrumentId } from "../core/instruments.ts";
import type { QuantizeGrid } from "../core/quantize.ts";
import type { TerrainEffect } from "../core/terrain.ts";
import type { PlaybackPlan } from "../core/playback-plan.ts";

/** Opaque handle to an audio buffer held by the adapter (keyed by id). */
export type BufferId = string;

// `ThereminWave` is a pure domain type; re-exported here so existing importers
// (the Tone adapter, the UI tools) can keep pulling it from the port boundary.
export type { ThereminWave };

/** One target of a pitch-bend glide: the (already scale-resolved) note to reach
 *  at fraction `t` of the note's length. The core resolves pin rows → note names
 *  so the adapter stays free of music theory. */
export interface BendPoint {
  readonly t: number;
  readonly noteName: string;
}

/** Mix + groove options shared by every transport-scheduled voice. */
export interface StepOptions {
  /** Linear mix level, 0..1. */
  readonly volume: number;
  /** Swing amount, 0..1 (off-beats lean late). */
  readonly swing: number;
  /** Echo send, 0..1 (0 = dry). */
  readonly echo: number;
  /** Tone/brightness, 0..1 (1 = fully open; lower darkens via a low-pass). */
  readonly tone: number;
  /** Wobble (chorus/vibrato depth), 0..1. Absent/0 = dry. */
  readonly wobble?: number;
  /** Crunch (bitcrush amount), 0..1. Absent/0 = clean. */
  readonly crunch?: number;
  /** Identity of the LANE these options describe (the layer id). Cells of one
   *  lane share one live fx chain (echo/tone/wobble/crunch are per-lane knobs);
   *  without this key the adapter built a chain PER CELL, and a busy car with
   *  knobs up put 30+ chorus/bitcrush nodes on the audio thread — measured
   *  dragging rendering to ~0.6x realtime (the "skipping with 5 instruments"
   *  report). Absent = no sharing (a chain per call, the safe default). */
  readonly laneKey?: string;
}

export interface SoundPort {
  /** Resume the (single, shared) AudioContext. Must be called from a user gesture. */
  resume(): Promise<void>;

  /** Load the built-in sample pack. Idempotent. */
  loadBuiltins(): Promise<void>;

  /** Record from the mic until stop() is called; resolves with a new BufferId.
   *  Rejects with MicDeniedError / NoMicError on permission/hardware failure. */
  startRecording(): Promise<void>;
  stopRecording(): Promise<BufferId>;
  /** Abandon a take that is opening or live. Idempotent and non-retriable: it
   *  invalidates this take, releases any browser capture tracks, and discards
   *  its bytes without creating a BufferId. A late getUserMedia resolution is
   *  released by the adapter before it can become the active recorder. */
  cancelRecording(): void;

  /** Capture a live Magic Pad performance: start a recorder that the theremin
   *  voice feeds into, then resolve with a new BufferId on stop. No mic needed —
   *  this records the synthesized voice, so it always works. */
  startPerformanceRecording(): Promise<void>;
  stopPerformanceRecording(): Promise<BufferId>;
  cancelPerformanceRecording(): void;
  /** Release an unattached recording (e.g. cancelled before dispatch) from memory. */
  discardRecording?(bufferId: BufferId): void;

  /** Bake an effect chain onto a source buffer, returning a new baked BufferId
   *  (render-once model). */
  renderEffects(source: BufferId, effects: readonly EffectDescriptor[]): Promise<BufferId>;

  /** Re-hydrate a recording buffer from a persisted blob (after reload), so a
   *  saved project's recorded clips play again. */
  rehydrate(bufferId: BufferId, blob: Blob): Promise<void>;

  /** The encoded bytes of a recorded buffer, for persistence. Null if unknown
   *  or if the buffer was synthesized rather than recorded. */
  getRecordingBlob(bufferId: BufferId): Blob | null;

  /** Decoded length in seconds of a held buffer, or null if unknown. Lets the
   *  UI snap a take to the nearest whole beat (see `nearestBeatLoop`). */
  getBufferDuration(bufferId: BufferId): number | null;

  /** Trigger a clip once, now. */
  play(clip: Clip, volume?: number): void;

  /** Resolve any asynchronous sample/effect work needed before a transport
   *  schedule is committed. Idempotent and cached by the adapter. The engine
   *  awaits this for every sounding clip before it starts the transport, so a
   *  cold bake cannot miss the first pass of the song. An explicit tempo prepares
   *  an upcoming edit without changing the currently sounding transport. */
  prepareClip(clip: Clip, tempoBpm?: number): Promise<void>;

  /** Pin resolved schedule buffers across a preparePlayback → schedulePlayback
   *  span so an LRU eviction during preparation cannot drop bar-1 registration. */
  beginPreparedStage?(): void;
  endPreparedStage?(): void;

  /** Prune recorded takes no longer reachable from live or undoable songs. */
  pruneRecordings?(retainedBufferIds: ReadonlySet<BufferId>): void;

  /** Audition a single melody note now (used when a kid taps a note cell), so
   *  the grid gives instant feedback without waiting for Play. Voiced with the
   *  lane's `instrument` so the preview matches what Play will sound like.
   *  `volume` (0..1, default 1) matches the lane's own level, so a LEVEL fader
   *  can answer a drag with a note that is actually that loud. */
  previewNote(noteName: string, instrument: InstrumentId, volume?: number): void;

  /** Schedule looping playback of a drum clip on the transport at the given
   *  step. Swing leans the off-beats late; echo adds a per-lane delay tail.
   *  `roll` subdivides the step into that many sub-hits (a fill) with a rising
   *  velocity; `lengthSteps` rings a built-in drum longer (stretch); `pitch`
   *  tunes it (semitones). For recordings/effected clips these last three are
   *  honored where they make sense (a sample still rings at its own length).
   *  `cycleBars` is how many bars the loop spans before repeating (1 = a single
   *  bar, today's default); `barOffset` places this voice that many bars into
   *  the cycle. The Song Train rides a whole arrangement by scheduling every
   *  car at `cycleBars` = the song length, each at its own `barOffset`. */
  scheduleStep(
    clip: Clip,
    stepIndex: number,
    totalSteps: number,
    opts: StepOptions,
    lengthSteps?: number,
    roll?: number,
    pitch?: number,
    cycleBars?: number,
    barOffset?: number,
  ): void;

  /** Schedule a looping melody note (pitched synth voice) on the transport at
   *  the given step. `noteName` is scientific pitch (e.g. "C4"). `lengthSteps`
   *  sustains the voice across that many steps; `roll` subdivides the start step
   *  into that many sub-hits (a fill). `bend`, when present, glides the voice's
   *  pitch through its points over the note's length (a swoop) — bend and roll
   *  are mutually exclusive (the core guarantees it). `cycleBars`/`barOffset`
   *  work as in `scheduleStep` (Song Train arrangement playback). */
  scheduleNote(
    noteName: string,
    instrument: InstrumentId,
    stepIndex: number,
    totalSteps: number,
    opts: StepOptions,
    lengthSteps?: number,
    roll?: number,
    bend?: readonly BendPoint[],
    cycleBars?: number,
    barOffset?: number,
  ): void;

  /** Real-time XY control for the theremin machine (resolved live, not baked). */
  setThereminXY(x: number, y: number): void;
  thereminOn(): void;
  thereminOff(): void;
  /** Choose the theremin's oscillator shape (applies live if a voice is held). */
  setThereminWaveform(wave: ThereminWave): void;

  /** Record the master output for exactly `bars` measures (plus a short ring-out
   *  tail for echo/reverb), starting the transport from bar 0. The caller must
   *  have already scheduled the voices to capture (clearScheduled + schedule*).
   *  Resolves with an `audio/wav` blob of the take; the transport is stopped
   *  when it resolves. This is how "send my song" renders the ride to a file —
   *  the take plays audibly while it records (the train rides once). */
  captureBars(bars: number, signal?: AbortSignal): Promise<Blob>;

  setTempo(bpm: number): void;
  startTransport(): void;
  stopTransport(): void;
  stopAll(): void;

  /** Ride through a terrain: glide into `effect` at the start of the NEXT bar,
   *  hold it for `holdBars`, then glide back to flat ground. A second call
   *  supersedes an in-flight one.
   *
   *  This deliberately does NOT go through `clearScheduled` + reschedule, and
   *  that is the whole point. Measured (`spike/tempo-phase.ts`): a tempo change
   *  on its own keeps the song perfectly in phase, because Tone's timeline is
   *  in tempo-independent ticks — but cancelling and re-scheduling exactly on a
   *  bar line DROPS that bar's downbeat, which is precisely the moment terrain
   *  lands on. Baked loops follow the new tempo via `playbackRate`, so nothing
   *  needs re-baking and the bake cache cannot grow.
   *
   *  Returns the ABSOLUTE bar span the terrain will occupy, so the view can
   *  draw it in the right place without computing a bar itself — or null when
   *  the transport is stopped, because terrain is something you ride through
   *  and there has to be a ride. */
  scheduleTerrain(
    effect: TerrainEffect,
    holdBars: number,
    bpm: number,
  ): { startBar: number; endBar: number } | null;

  /** Drop any armed terrain and return to flat ground immediately. */
  clearTerrain(): void;

  /** BACKWARDS mode: while on, every scheduled sample voice plays its buffer
   *  reversed (melody synths keep playing forward — they have no tape to
   *  flip). Takes effect at the next (re)schedule; the engine reconciles on
   *  toggle so a playing song flips without stopping. */
  setReversed(on: boolean): void;

  /** Apply a single-car plan, retaining already sounding, unchanged lanes. */
  updateLoopSchedule(plan: PlaybackPlan): void;

  /** Remove the entire schedule without stopping the transport. Used when
   *  starting playback and when replacing a full-train arrangement. */
  clearScheduled(): void;

  /** Set the global snap grid for one-off triggers (`play`). "off" disables
   *  snapping. Looping steps (`scheduleStep`) are already bar-aligned. */
  setQuantize(grid: QuantizeGrid): void;

  /** Current playhead step (0..totalSteps-1) from the running transport, or -1
   *  when stopped. Drives the Loop Stage playhead. */
  getTransportStep(totalSteps: number): number;

  /** Absolute bar index since the transport started (0-based), or -1 when
   *  stopped. The Song Train Tracks strip maps `bar % songBars` to the car
   *  currently riding, to light it up. */
  getTransportBar(): number;

  /** Absolute song position in bars, fractional, or -1 when stopped — FOR
   *  DRAWING. Unlike the two reads above it advances every frame: the audio
   *  clock itself moves a hardware buffer at a time, which a moving picture
   *  shows as judder. Same average position, so sync is unchanged.
   *  `frameMs` is the frame's own timestamp (what `requestAnimationFrame`
   *  passes): frames are evenly spaced, the moment a callback RUNS is not, and
   *  reading the wall clock there measured up to 3.6× uneven motion. */
  getTransportBars(frameMs?: number): number;
}

export class MicDeniedError extends Error {
  constructor() {
    super("Microphone permission denied");
    this.name = "MicDeniedError";
  }
}

export class NoMicError extends Error {
  constructor() {
    super("No microphone available");
    this.name = "NoMicError";
  }
}
