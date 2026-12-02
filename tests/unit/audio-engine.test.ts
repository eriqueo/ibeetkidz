import { describe, expect, it, vi } from "vitest";
import { AudioEngine } from "../../src/core/audio-engine.ts";
import { schedulePlayback, type PlaybackPlan } from "../../src/core/playback-plan.ts";
import {
  emptyProject,
  makeLayer,
  reduce,
} from "../../src/core/project-state.ts";
import type { Clip, Layer, Project } from "../../src/core/types.ts";
import type { SoundPort } from "../../src/ports/sound-port.ts";
import { LATCH_HOLD_BARS, NEUTRAL_TERRAIN, TERRAIN, combineModes, type TerrainEffect } from "../../src/core/terrain.ts";

/** A SoundPort that records the (cycleBars, barOffset) of every scheduled voice,
 *  so we can assert the Song Train lays cars out across the right bars without
 *  touching Tone/audio. Everything else is an inert stub. */
interface Sched {
  readonly clipId: string;
  readonly cycleBars: number;
  readonly barOffset: number;
  /** WHERE in the bar the hit was placed. BACKWARDS is a claim about this
   *  number, so a fake that threw it away could not tell a reversed song from
   *  an unreversed one — which is how "plays backwards" shipped meaning only
   *  "each sample plays backwards in its original slot". */
  readonly stepIndex: number;
  readonly totalSteps: number;
}

class FakeSoundPort implements SoundPort {
  readonly scheduled: Sched[] = [];
  readonly events: string[] = [];
  prepareClipImpl: (clip: Clip) => Promise<void> = async () => {};
  clears = 0;
  loopUpdates = 0;
  /** Bars requested of the last captureBars call, with the schedule snapshot
   *  visible at capture time (renderSong must schedule BEFORE capturing). */
  captured: { bars: number; scheduledAtCapture: number } | null = null;
  captureBarsImpl?: ((bars: number, signal?: AbortSignal) => Promise<Blob>) | undefined;

  async captureBars(bars: number, signal?: AbortSignal): Promise<Blob> {
    this.captured = { bars, scheduledAtCapture: this.scheduled.length };
    if (this.captureBarsImpl) return this.captureBarsImpl(bars, signal);
    return new Blob([], { type: "audio/wav" });
  }

  scheduleStep(
    clip: Clip,
    stepIndex: number,
    totalSteps: number,
    _opts: unknown,
    _lengthSteps?: number,
    _roll?: number,
    _pitch?: number,
    cycleBars = 1,
    barOffset = 0,
  ): void {
    this.scheduled.push({ clipId: clip.id, cycleBars, barOffset, stepIndex, totalSteps });
    this.events.push(`schedule:${clip.id}`);
  }
  clearScheduled(): void {
    this.clears++;
    this.scheduled.length = 0;
  }
  updateLoopSchedule(plan: PlaybackPlan): void {
    this.loopUpdates++;
    this.scheduled.length = 0;
    schedulePlayback(plan, this);
  }

  /** Terrain rides requested, in order, plus how often flat ground was forced. */
  readonly terrains: { effect: TerrainEffect; holdBars: number; bpm: number }[] = [];
  terrainClears = 0;
  /** Pretend the ride is at bar 7, so callers can be checked on what they do
   *  with the span the real transport hands back. */
  scheduleTerrain(
    effect: TerrainEffect, holdBars: number, bpm: number,
  ): { startBar: number; endBar: number } | null {
    this.terrains.push({ effect, holdBars, bpm });
    return { startBar: 8, endBar: 8 + holdBars };
  }
  clearTerrain(): void {
    this.terrainClears++;
  }

  /** BACKWARDS toggles received, latest state last. */
  readonly reversedStates: boolean[] = [];
  setReversed(on: boolean): void {
    this.reversedStates.push(on);
  }

  // ── inert stubs ──────────────────────────────────────────────────────────
  async resume(): Promise<void> {}
  async loadBuiltins(): Promise<void> {}
  async startRecording(): Promise<void> {}
  async stopRecording(): Promise<string> {
    return "b";
  }
  cancelRecording(): void {}
  async startPerformanceRecording(): Promise<void> {}
  cancelPerformanceRecording(): void {}
  async stopPerformanceRecording(): Promise<string> {
    return "b";
  }
  async renderEffects(): Promise<string> {
    return "b";
  }
  async rehydrate(): Promise<void> {}
  async prepareClip(clip: Clip): Promise<void> {
    this.events.push(`prepare:${clip.id}`);
    await this.prepareClipImpl(clip);
    this.events.push(`prepared:${clip.id}`);
  }
  getRecordingBlob(): Blob | null {
    return null;
  }
  getBufferDuration(): number | null {
    return null;
  }
  play(): void {}
  previewNote(): void {}
  scheduleNote(): void {}
  setThereminXY(): void {}
  thereminOn(): void {}
  thereminOff(): void {}
  setThereminWaveform(): void {}
  setTempo(): void {}
  startTransport(): void {
    this.events.push(`start:${this.scheduled.length}`);
  }
  stopTransport(): void {}
  stopAll(): void {}
  setQuantize(): void {}
  getTransportStep(): number {
    return -1;
  }
  /** Drivable, so the loop-count tests can walk the song forward a bar at a
   *  time. -1 is "stopped", which is what the real port reports. */
  bar = -1;
  getTransportBar(): number {
    return this.bar;
  }
  getTransportBars(): number {
    return this.bar;
  }
}

/** A project with one drum lane (a single hit at step 0) per car. */
function oneHitCar(): Project {
  let s = reduce(emptyProject("eng"), {
    type: "addClip",
    clip: {
      id: "d1",
      source: { kind: "recording", bufferId: "buf" },
      effects: [],
      color: "#fff",
      label: "d1",
    },
  });
  s = reduce(s, { type: "addLayer", layer: makeLayer({ id: "d1", clipId: "d1" }) });
  return reduce(s, { type: "toggleStep", layerId: "d1", index: 0 });
}

async function booted(sound: FakeSoundPort): Promise<AudioEngine> {
  const engine = new AudioEngine(sound);
  await engine.start();
  return engine;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Just the BAR placement of everything scheduled. The arrangement tests are
 *  about which bar a car lands in; where the hit sits inside that bar is the
 *  BACKWARDS tests' business, and mixing the two would make every arrangement
 *  expectation carry a step index it does not care about. */
function bars(sound: FakeSoundPort): { clipId: string; cycleBars: number; barOffset: number }[] {
  return sound.scheduled.map(({ clipId, cycleBars, barOffset }) => ({ clipId, cycleBars, barOffset }));
}

/** Two DISTINCT cars, one bar each, in train order A then B. Distinct clips on
 *  purpose: `duplicateCar` would give both cars the same clip id, and the
 *  bar-order test has to be able to say which car moved. */
function twoCarTrain(): Project {
  const clip = (id: string): Clip => ({
    id, source: { kind: "recording", bufferId: id }, effects: [], color: "#fff", label: id,
  });
  let s = reduce(emptyProject("eng"), { type: "addClip", clip: clip("carA") });
  s = reduce(s, { type: "addLayer", layer: makeLayer({ id: "lA", clipId: "carA" }) });
  s = reduce(s, { type: "toggleStep", layerId: "lA", index: 0 });
  s = reduce(s, { type: "addCar", id: "car-B" });
  s = reduce(s, { type: "addClip", clip: clip("carB") });
  s = reduce(s, { type: "addLayer", layer: makeLayer({ id: "lB", clipId: "carB" }) });
  s = reduce(s, { type: "toggleStep", layerId: "lB", index: 0 });
  return reduce(s, { type: "addToTrain", instanceId: "iB", partId: "car-B" });
}

describe("AudioEngine playCarOnce", () => {
  it("plays the car for one bar, then stops", async () => {
    vi.useFakeTimers();
    try {
      const sound = new FakeSoundPort();
      const engine = await booted(sound);
      const project = { ...twoCarTrain(), tempoBpm: 120 }; // one bar = 2000 ms
      const once = engine.playCarOnce("car-B", project);
      await vi.advanceTimersByTimeAsync(1900);
      expect(engine.isPlaying).toBe(true);
      await vi.advanceTimersByTimeAsync(200);
      await once;
      expect(engine.isPlaying).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a second tap restarts the bar and the first tap's stop is void", async () => {
    vi.useFakeTimers();
    try {
      const sound = new FakeSoundPort();
      const engine = await booted(sound);
      const project = { ...twoCarTrain(), tempoBpm: 120 };
      const first = engine.playCarOnce(project.parts[0]!.id, project);
      await vi.advanceTimersByTimeAsync(1500);
      expect(engine.isPlaying).toBe(true);
      const second = engine.playCarOnce("car-B", project);
      await vi.advanceTimersByTimeAsync(1000); // past the FIRST tap's bar end
      await first;
      expect(engine.isPlaying).toBe(true);
      await vi.advanceTimersByTimeAsync(1100);
      await second;
      expect(engine.isPlaying).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("AudioEngine rehearsal", () => {
  /** Two cars with a hit on every step: 32 plan events, several slices. */
  function busyTrain(): Project {
    const project = twoCarTrain();
    return { ...project, parts: project.parts.map((part) => ({
      ...part, layers: part.layers.map((layer) => ({
        ...layer, steps: layer.steps.map(() => ({ row: 0, length: 1 })),
      })),
    })) };
  }

  it("schedules the whole ride silently, then banks it", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = busyTrain();
    await engine.playRide(project);
    const rideEvents = sound.scheduled.length;
    engine.stop();
    sound.events.length = 0;

    await engine.rehearse(project);

    expect(sound.events.filter((e) => e.startsWith("schedule:")).length).toBe(rideEvents);
    expect(sound.events.some((e) => e.startsWith("start:"))).toBe(false);
    expect(sound.scheduled.length).toBe(0); // cleared → the adapter banks the voices
    expect(engine.isPlaying).toBe(false);
  });

  it("gives way to a Ride pressed while it runs", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = busyTrain();
    const rehearsal = engine.rehearse(project);
    await engine.playRide(project);
    const rideEvents = sound.scheduled.length;
    await rehearsal;

    // The rehearsal neither cleared the live schedule nor added to it.
    expect(sound.scheduled.length).toBe(rideEvents);
    expect(engine.isPlaying).toBe(true);
  });

  it("does nothing while music is playing", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = busyTrain();
    await engine.playRide(project);
    const clears = sound.clears;
    await engine.rehearse(project);
    expect(sound.clears).toBe(clears);
  });
});

describe("AudioEngine play modes", () => {
  it.each([
    { volume: 0.3 }, { swing: 0.7 }, { echo: 0.4 }, { tone: 0.2 },
    { wobble: 0.8 }, { crunch: 0.5 }, { muted: true },
    { steps: [{ row: 4, length: 3, roll: 2 }] },
  ] satisfies Partial<Layer>[])("reconciles audible lane changes: %j", async (change) => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = oneHitCar();
    await engine.playLoop(project);
    const clears = sound.clears;
    await engine.reconcile({ ...project, parts: project.parts.map((part) => ({
      ...part, layers: part.layers.map((layer) => ({ ...layer, ...change })),
    })) });
    expect(sound.clears).toBe(clears);
    expect(sound.loopUpdates).toBe(2);
  });

  it.each([
    { effects: [{ id: "reverse", amount: 1 }] },
    { loopBeats: 4 },
    { source: { kind: "recording", bufferId: "new-take" } },
  ] satisfies Partial<Clip>[])("reconciles audible clip changes: %j", async (change) => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = oneHitCar();
    await engine.playLoop(project);
    const clears = sound.clears;
    await engine.reconcile({ ...project, clips: { ...project.clips,
      d1: { ...project.clips.d1!, ...change },
    } });
    expect(sound.clears).toBe(clears);
    expect(sound.loopUpdates).toBe(2);
  });

  it("keeps sounding voices across no-ops, navigation, and cosmetic edits", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = twoCarTrain();
    await engine.playRide(project);
    const events = [...sound.events];
    const clears = sound.clears;
    await engine.reconcile(project);
    await engine.reconcile({
      ...project,
      activePartId: project.parts[0]!.id,
      parts: project.parts.map((part) => ({ ...part, name: "Blue car", color: "#00f", carType: "tanker" })),
      clips: Object.fromEntries(Object.entries(project.clips).map(([id, clip]) =>
        [id, { ...clip, label: "Renamed", color: "#00f" }])),
    });
    expect(sound.clears).toBe(clears);
    expect(sound.events).toEqual(events);
  });

  it("prepares a repeated car's sample only once for the whole ride", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    let project = oneHitCar();
    for (let i = 0; i < 2; i++) project = reduce(project, {
      type: "addToTrain", instanceId: `repeat-${i}`, partId: project.activePartId,
    });
    await engine.playRide(project);
    expect(sound.scheduled).toHaveLength(3);
    expect(sound.events.filter((event) => event === "prepare:d1")).toHaveLength(1);
  });

  it("undo to the sounding plan cancels a pending audible edit without rebuilding", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = oneHitCar();
    await engine.playLoop(project);
    const clears = sound.clears;
    const gate = deferred();
    sound.prepareClipImpl = () => gate.promise;
    const pending = engine.reconcile(reduce(project, { type: "toggleStep", layerId: "d1", index: 1 }));
    // This must return without waiting for the cold edit's preparation.
    await engine.reconcile(project);
    gate.resolve();
    await pending;
    expect(sound.clears).toBe(clears);
    expect(sound.loopUpdates).toBe(1);
    expect(sound.scheduled.map((event) => event.stepIndex)).toEqual([0]);
  });

  it("still replaces audible edits and rebuilds after stop and export", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    let project = oneHitCar();
    await engine.playLoop(project);
    project = reduce(project, { type: "toggleStep", layerId: "d1", index: 1 });
    await engine.reconcile(project);
    expect(sound.scheduled.map((event) => event.stepIndex)).toEqual([0, 1]);
    engine.stop();
    const clears = sound.clears;
    await engine.playLoop(project);
    expect(sound.clears).toBe(clears + 1);
    await engine.renderSong(project);
    await engine.playLoop(project);
    expect(sound.scheduled).toHaveLength(2);
  });

  it("prepares every cold clip before registering schedules and starting transport", async () => {
    const sound = new FakeSoundPort();
    const gate = deferred();
    sound.prepareClipImpl = () => gate.promise;
    const engine = await booted(sound);

    const play = engine.playLoop(oneHitCar());
    await Promise.resolve();
    expect(sound.events).toEqual(["prepare:d1"]);
    expect(sound.scheduled).toHaveLength(0);

    gate.resolve();
    await play;
    expect(sound.events).toEqual([
      "prepare:d1",
      "prepared:d1",
      "schedule:d1",
      "start:1",
    ]);
  });

  it("never commits a stale preparation after a newer play intent", async () => {
    const sound = new FakeSoundPort();
    const stale = deferred();
    sound.prepareClipImpl = (clip) => clip.id === "d1" ? stale.promise : Promise.resolve();
    const engine = await booted(sound);

    const first = engine.playLoop(oneHitCar());
    await Promise.resolve();
    await engine.playRide(twoCarTrain());
    expect(sound.events.filter((event) => event.startsWith("start:"))).toEqual(["start:2"]);
    expect(bars(sound).map((entry) => entry.clipId)).toEqual(["carA", "carB"]);

    stale.resolve();
    await first;
    expect(sound.events.filter((event) => event.startsWith("start:"))).toEqual(["start:2"]);
    expect(bars(sound).map((entry) => entry.clipId)).toEqual(["carA", "carB"]);
  });

  it("keeps the old schedule until the newest rapid reconcile is ready", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    await engine.playRide(twoCarTrain());
    const before = bars(sound);
    const stale = deferred();
    sound.prepareClipImpl = (clip) => clip.id === "d1" ? stale.promise : Promise.resolve();

    const first = engine.reconcile(oneHitCar());
    await Promise.resolve();
    expect(bars(sound)).toEqual(before);

    await engine.reconcile(twoCarTrain());
    expect(bars(sound).map((entry) => entry.clipId)).toEqual(["carA", "carB"]);
    stale.resolve();
    await first;
    expect(bars(sound).map((entry) => entry.clipId)).toEqual(["carA", "carB"]);
  });

  it("does not start transport when cold preparation fails", async () => {
    const sound = new FakeSoundPort();
    sound.prepareClipImpl = async () => { throw new Error("bake failed"); };
    const engine = await booted(sound);

    await expect(engine.playLoop(oneHitCar())).rejects.toThrow("bake failed");
    expect(sound.scheduled).toHaveLength(0);
    expect(sound.events.some((event) => event.startsWith("start:"))).toBe(false);
    expect(engine.isPlaying).toBe(false);
  });

  it("loop mode schedules the active car at one bar, offset 0", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    await engine.playLoop(oneHitCar());
    expect(engine.playMode).toBe("loop");
    expect(bars(sound)).toEqual([
      { clipId: "d1", cycleBars: 1, barOffset: 0 },
    ]);
  });

  it("ride mode lays each train slot across consecutive bars of the song", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    // Add a second library car and place it on the train → a 2-bar song.
    const base = oneHitCar();
    let project = reduce(base, { type: "duplicateCar", partId: base.activePartId!, id: "car-2" });
    project = reduce(project, { type: "addToTrain", instanceId: "i2", partId: "car-2" });
    await engine.playRide(project);
    expect(engine.playMode).toBe("ride");
    // Each slot's lane scheduled at cycleBars = 2 (song length), at bars 0 and 1.
    expect(bars(sound)).toEqual([
      { clipId: "d1", cycleBars: 2, barOffset: 0 },
      { clipId: "d1", cycleBars: 2, barOffset: 1 },
    ]);
  });

  it("ride honors repeats: the same car placed twice fills consecutive bars", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    // Place the default car a SECOND time, then car-2 → a 3-bar song.
    const base = oneHitCar();
    let project = reduce(base, { type: "duplicateCar", partId: base.activePartId!, id: "car-2" });
    const car1 = project.parts[0]!.id;
    project = reduce(project, { type: "addToTrain", instanceId: "r2", partId: car1 });
    project = reduce(project, { type: "addToTrain", instanceId: "i2", partId: "car-2" });
    await engine.playRide(project);
    expect(bars(sound)).toEqual([
      { clipId: "d1", cycleBars: 3, barOffset: 0 },
      { clipId: "d1", cycleBars: 3, barOffset: 1 },
      { clipId: "d1", cycleBars: 3, barOffset: 2 },
    ]);
  });

  it("ride skips muted (tarped) cars — that bar is silent but still occupies its slot", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    // 3-bar song; tarp the middle slot.
    const base = oneHitCar();
    let project = reduce(base, { type: "duplicateCar", partId: base.activePartId!, id: "car-2" });
    const car1 = project.parts[0]!.id;
    project = reduce(project, { type: "addToTrain", instanceId: "mid", partId: "car-2" });
    project = reduce(project, { type: "addToTrain", instanceId: "last", partId: car1 });
    project = reduce(project, { type: "muteCar", instanceId: "mid", muted: true });
    await engine.playRide(project);
    // Bars 0 and 2 sound at cycleBars = 3; bar 1 (muted) is skipped.
    expect(bars(sound)).toEqual([
      { clipId: "d1", cycleBars: 3, barOffset: 0 },
      { clipId: "d1", cycleBars: 3, barOffset: 2 },
    ]);
  });

  it("playCarLoop loops a single car at one bar regardless of the train", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const base = oneHitCar();
    let project = reduce(base, { type: "duplicateCar", partId: base.activePartId!, id: "car-2" });
    project = reduce(project, { type: "addToTrain", instanceId: "i2", partId: "car-2" });
    await engine.playCarLoop(project.parts[0]!.id, project);
    expect(engine.playMode).toBe("loop");
    expect(bars(sound)).toEqual([
      { clipId: "d1", cycleBars: 1, barOffset: 0 },
    ]);
  });

  it("a one-car ride is identical to a loop (byte-for-byte schedule)", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    await engine.playRide(oneHitCar());
    expect(bars(sound)).toEqual([
      { clipId: "d1", cycleBars: 1, barOffset: 0 },
    ]);
  });

  it("renderSong schedules the ride, captures the song's bar count, then stops", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const base = oneHitCar();
    let project = reduce(base, { type: "duplicateCar", partId: base.activePartId!, id: "car-2" });
    project = reduce(project, { type: "addToTrain", instanceId: "i2", partId: "car-2" });
    const blob = await engine.renderSong(project);
    expect(blob.type).toBe("audio/wav");
    // Both train slots were on the transport when the capture ran (a 2-bar song).
    expect(sound.captured).toEqual({ bars: 2, scheduledAtCapture: 2 });
    // Fully torn down afterwards: not playing, schedule cleared.
    expect(engine.isPlaying).toBe(false);
    expect(sound.scheduled).toHaveLength(0);
  });

  it("renderSong stops playback even when the capture fails", async () => {
    const sound = new FakeSoundPort();
    sound.captureBars = async () => {
      throw new Error("boom");
    };
    const engine = await booted(sound);
    await expect(engine.renderSong(oneHitCar())).rejects.toThrow("boom");
    expect(engine.isPlaying).toBe(false);
    expect(sound.scheduled).toHaveLength(0);
  });

  it("reconcile re-clears and follows the active mode on edits", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const base = oneHitCar();
    let project = reduce(base, { type: "duplicateCar", partId: base.activePartId!, id: "car-2" });
    project = reduce(project, { type: "addToTrain", instanceId: "i2", partId: "car-2" });
    await engine.playRide(project);
    const clearsAfterPlay = sound.clears;
    await engine.reconcile({ ...project, tempoBpm: project.tempoBpm + 10 });
    expect(sound.clears).toBe(clearsAfterPlay + 1);
    expect(sound.scheduled).toHaveLength(2); // still the whole song
  });
});

describe("AudioEngine terrain", () => {
  it("rides a terrain only while the song is actually playing", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = oneHitCar();

    engine.applyTerrain("hill", project); // stopped — nothing to ride through
    expect(sound.terrains).toHaveLength(0);

    await engine.playRide(project);
    engine.applyTerrain("hill", project);
    expect(sound.terrains).toHaveLength(1);

    engine.stop();
    engine.applyTerrain("hill", project);
    expect(sound.terrains).toHaveLength(1);
  });

  it("passes the terrain's effect, hold and the song's own tempo down", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = { ...oneHitCar(), tempoBpm: 96 };
    await engine.playRide(project);

    engine.applyTerrain("bridge", project, 3);
    expect(sound.terrains[0]).toEqual({
      effect: TERRAIN.bridge,
      holdBars: 3,
      bpm: 96,
    });
  });

  it("defaults to a couple of bars, not one", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = oneHitCar();
    await engine.playRide(project);
    engine.applyTerrain("rain", project);
    expect(sound.terrains[0]?.holdBars).toBe(2);
  });

  it("terrain never schedules or clears voices — it is not a reschedule", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = oneHitCar();
    await engine.playRide(project);
    const clearsBefore = sound.clears;
    const scheduledBefore = sound.scheduled.length;

    engine.applyTerrain("hill", project);

    // The whole point of test 0: a hill must not go through the reschedule
    // path, because cancel+reschedule on a bar line drops that bar's downbeat.
    expect(sound.clears).toBe(clearsBefore);
    expect(sound.scheduled).toHaveLength(scheduledBefore);
  });

  it("clearTerrain returns to flat ground", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    engine.clearTerrain();
    expect(sound.terrainClears).toBe(1);
  });

  it("toggleMode latches and STACKS: on, stacked, then off one at a time", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = oneHitCar();
    await engine.playRide(project);

    // On: the mode's own effect, held effectively forever (the latch).
    const on = engine.toggleMode("hill", project);
    expect(on).toEqual({ on: true, atBar: 8 });
    expect(sound.terrains[0]?.effect).toEqual(combineModes(["hill"], "hill"));
    expect(sound.terrains[0]?.holdBars).toBe(LATCH_HOLD_BARS);

    // A second mode STACKS — one combined effect, both still latched.
    engine.toggleMode("rain", project);
    expect([...engine.latchedModes].sort()).toEqual(["hill", "rain"]);
    expect(sound.terrains[1]?.effect).toEqual(combineModes(["hill", "rain"], "rain"));

    // Toggling one off leaves the other in force…
    engine.toggleMode("hill", project);
    expect([...engine.latchedModes]).toEqual(["rain"]);
    expect(sound.terrains[2]?.effect).toEqual(combineModes(["rain"], "hill"));

    // …and toggling the last one off IS the revert: the empty set is neutral.
    engine.toggleMode("rain", project);
    expect(engine.latchedModes.size).toBe(0);
    expect(sound.terrains[3]?.effect).toEqual({ ...NEUTRAL_TERRAIN, rampBeats: TERRAIN.rain.rampBeats });
  });

  it("a latch needs a ride, and stopping the ride drops them all", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = oneHitCar();

    // Not playing: refused, nothing scheduled, nothing latched.
    expect(engine.toggleMode("hill", project)).toEqual({ on: false, atBar: null });
    expect(sound.terrains).toHaveLength(0);
    expect(engine.latchedModes.size).toBe(0);

    await engine.playRide(project);
    engine.toggleMode("night", project);
    engine.toggleMode("tiny", project);
    expect(engine.latchedModes.size).toBe(2);
    engine.stop();
    expect(engine.latchedModes.size).toBe(0);
  });

  it("toggleReversed flips the port and reconciles a playing song in place", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = oneHitCar();
    await engine.playRide(project);
    const clearsBefore = sound.clears;

    expect(await engine.toggleReversed(project)).toBe(true);
    expect(sound.reversedStates).toEqual([true]);
    // The flip is HEARD without stopping: a reconcile, not a stop/start.
    expect(sound.clears).toBe(clearsBefore + 1);

    expect(await engine.toggleReversed(project)).toBe(false);
    expect(sound.reversedStates).toEqual([true, false]);
  });

  it("BACKWARDS mirrors the STEPS in the bar, not just the samples", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    // One hit, on the downbeat.
    const project = oneHitCar();
    await engine.playRide(project);
    const forward = sound.scheduled.at(-1)!;
    expect(forward.stepIndex).toBe(0);

    await engine.toggleReversed(project);
    const back = sound.scheduled.at(-1)!;
    // Played backwards, the FIRST hit of the bar is the LAST thing you hear.
    // This is the assertion the shipped version would have failed: it flipped
    // the sample and left the hit sitting on the downbeat.
    expect(back.stepIndex).toBe(forward.totalSteps - 1);
    expect(back.totalSteps).toBe(forward.totalSteps);

    await engine.toggleReversed(project);
    expect(sound.scheduled.at(-1)!.stepIndex).toBe(0);
  });

  it("BACKWARDS mirrors the ORDER of the train's bars", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = twoCarTrain();
    await engine.playRide(project);
    const forward = sound.scheduled.map((s) => s.barOffset);
    expect(new Set(forward)).toEqual(new Set([0, 1]));

    sound.scheduled.length = 0;
    await engine.toggleReversed(project);
    // Same two bars, opposite order: the car that played second now plays
    // first. A song run backwards has to end at its beginning.
    const byClip = (id: string): number =>
      sound.scheduled.find((s) => s.clipId === id)!.barOffset;
    expect(byClip("carA")).toBe(1);
    expect(byClip("carB")).toBe(0);
  });
});

describe("endless playback", () => {
  it("stop clears latched terrain and engine.stop during renderSong aborts export without wedging subsequent play or render", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    const project = oneHitCar();
    await engine.playRide(project);
    engine.toggleMode("night", project);
    const clearsBefore = sound.terrainClears;
    engine.stop();
    expect(sound.terrainClears).toBeGreaterThan(clearsBefore);
    expect(engine.latchedModes.size).toBe(0);

    // Abort an active renderSong via stop(), then immediately start playLoop()
    // before the aborted promise settles: the old finally must not stop it.
    let rejectCapture: ((err: unknown) => void) | undefined;
    sound.captureBarsImpl = (_bars, signal) =>
      new Promise<Blob>((_resolve, reject) => {
        rejectCapture = reject;
        signal?.addEventListener("abort", () => reject(new DOMException("Song export cancelled", "AbortError")), { once: true });
      });
    const abortedExport = engine.renderSong(project);
    await Promise.resolve();
    engine.stop();
    await expect(abortedExport).rejects.toMatchObject({ name: "AbortError" });
    rejectCapture?.(new DOMException("Song export cancelled", "AbortError"));

    // Subsequent playLoop and renderSong recover cleanly.
    sound.captureBarsImpl = undefined;
    await engine.playLoop(project);
    expect(engine.isPlaying).toBe(true);
    const blob = await engine.renderSong(project);
    expect(blob.type).toBe("audio/wav");

    // Replacement playback (playLoop / playCarLoop) aborts an in-flight renderSong.
    let activeSignal: AbortSignal | undefined;
    sound.captureBarsImpl = (_bars, signal) =>
      new Promise<Blob>((_resolve, reject) => {
        activeSignal = signal;
        signal?.addEventListener("abort", () => reject(new DOMException("Song export cancelled", "AbortError")), { once: true });
      });
    const replacedExport = engine.renderSong(project);
    await vi.waitFor(() => expect(activeSignal).toBeDefined());
    const stopTransport = vi.spyOn(sound, "stopTransport");
    await engine.playLoop(project);
    expect(activeSignal?.aborted).toBe(true);
    await expect(replacedExport).rejects.toMatchObject({ name: "AbortError" });
    expect(engine.isPlaying).toBe(true);
    expect(stopTransport).not.toHaveBeenCalled();

    let carSignal: AbortSignal | undefined;
    sound.captureBarsImpl = (_bars, signal) =>
      new Promise<Blob>((_resolve, reject) => {
        carSignal = signal;
        signal?.addEventListener("abort", () => reject(new DOMException("Song export cancelled", "AbortError")), { once: true });
      });
    const carExport = engine.renderSong(project);
    await vi.waitFor(() => expect(carSignal).toBeDefined());
    stopTransport.mockClear();
    await engine.playCarLoop(project.activePartId!, project);
    expect(carSignal?.aborted).toBe(true);
    await expect(carExport).rejects.toMatchObject({ name: "AbortError" });
    expect(engine.isPlaying).toBe(true);
    expect(stopTransport).not.toHaveBeenCalled();
  });

  it("keeps both Ride and Workshop Loop running without a hidden finite-count API", async () => {
    const sound = new FakeSoundPort();
    const engine = await booted(sound);
    expect("setRideLoops" in engine).toBe(false);
    expect("tickRide" in engine).toBe(false);

    const project = twoCarTrain();
    await engine.playRide(project);
    sound.bar = 9999;
    expect(engine.isPlaying).toBe(true);

    await engine.playLoop(project);
    sound.bar = 20_000;
    expect(engine.isPlaying).toBe(true);
  });
});
