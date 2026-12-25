// AppContext: the React-native equivalent of the old MachineContext. Owns the
// app singletons (sound/storage/engine/rng/store) — created once at module load
// so React StrictMode's double-mount can't spin up two AudioContexts — and
// exposes a stable API plus hooks for reading project state.

import {
  createContext,
  useContext,
  useSyncExternalStore,
  type FC,
  type ReactNode,
} from "react";
import { ToneSoundPort } from "../adapters/tone-sound-port.ts";
import { LocalStoragePort } from "../adapters/local-storage-port.ts";
import { QuotaExceededError, StorageError, reachableBlobIds } from "../ports/storage-port.ts";
import { AudioEngine } from "../core/audio-engine.ts";
import { createRng, type RngPort } from "../core/rng.ts";
import {
  generateBeat,
  hasUntouchedStarter,
  startEmpty,
  starterBeat,
  type MelodyVoice,
} from "../core/generative.ts";
import {
  activeLayers,
  emptyProject,
  initHistory,
  reduce,
} from "../core/project-state.ts";
import { MAX_BPM, type Command, type Project } from "../core/types.ts";
import { lostBy, offersUndo } from "../core/undoable.ts";
import { commandHistoryPolicy } from "../core/command-policy.ts";
import type { KidMessage } from "../core/project-schema.ts";
import type { SoundPort } from "../ports/sound-port.ts";
import { createStore, type Store } from "../state/store.ts";
import { EventBus } from "../game/EventBus.ts";
import type { EventMap } from "../game/EventBus.ts";
import { getFocusState } from "../game/game-host.ts";
import type { FocusState } from "../game/input/focus-navigator.ts";
import { melodyVoices } from "../game/instrument-station.ts";
import type Phaser from "phaser";
import { attachPerfProbe } from "./perf-probe.ts";
import {
  latestStorageFailure,
  recordStorageResult,
  StorageDiagnosticReport,
  type StorageStep,
} from "./storage-diagnostics.tsx";

// ── Singletons (one per page load) ──────────────────────────────────────────
const toneSound = new ToneSoundPort();
const sound: SoundPort = toneSound;
const storage = new LocalStoragePort();
const engine = new AudioEngine(sound);
const rng: RngPort = createRng(Date.now() & 0xffffffff);

/**
 * The characters a SURPRISE may hand its tune to, bound here at the composition
 * root because the station sheets live in `game/` and the core must not import
 * from it. Read at surprise time rather than captured at load, so a voice tuned
 * in `?tune` reaches the next surprise.
 */
const surpriseVoices = (): MelodyVoice[] => melodyVoices();
// A brand-new song opens with the starter beat in car 1 (card C5): its first
// Ride plays something. A saved song replaces this in `loadLast`, untouched.
// It is the starting state, not a history entry, so it cannot be "undone" into
// silence by accident; START EMPTY in the Workshop is the deliberate way out.
const store: Store = createStore(initHistory(
  starterBeat().reduce(reduce, emptyProject(`proj-${Date.now()}`)),
));

const getProject = (): Project => store.getSnapshot().present;

// The offer is application state, not scene state. A scene may be destroyed
// while the child travels, but the history entry it describes remains current.
// Owning the deadline here also prevents every new scene from restarting a
// fresh seven-second timer for an increasingly stale offer.
const UNDO_OFFER_MS = 7000;
let currentUndoOffer: string | null = null;
let undoOfferTimer: ReturnType<typeof setTimeout> | undefined;

function withdrawUndoOffer(): void {
  if (undoOfferTimer) clearTimeout(undoOfferTimer);
  undoOfferTimer = undefined;
  currentUndoOffer = null;
  EventBus.emit("undo-withdrawn");
}

function publishUndoOffer(lost: string): void {
  if (undoOfferTimer) clearTimeout(undoOfferTimer);
  currentUndoOffer = lost;
  EventBus.emit("undo-offered", lost);
  undoOfferTimer = setTimeout(withdrawUndoOffer, UNDO_OFFER_MS);
}

// Scenes attach their presentation adapter before announcing readiness. Replay
// the authoritative current value so navigation cannot make the offer vanish.
EventBus.on("current-scene-ready", (scene) => {
  if (currentUndoOffer) EventBus.emit("undo-offered", currentUndoOffer);
  publishHistory(true);
  maybeOfferStarterEmpty(scene.scene.key);
});

// The UNDO and REDO keys (card C6) are always on screen, so they need to know
// whether there is anything behind them. Sent only when an answer changes,
// and re-sent to a scene that has just become current.
let publishedHistory = "";
function publishHistory(force = false): void {
  const { past, future } = store.getSnapshot();
  const canUndo = past.length > 0;
  const canRedo = future.length > 0;
  const key = `${canUndo}/${canRedo}`;
  if (!force && key === publishedHistory) return;
  publishedHistory = key;
  EventBus.emit("history-changed", canUndo, canRedo);
}
store.subscribe(() => publishHistory());

// START EMPTY (card C5). Offered ONCE per visit to the app, the first time the
// Workshop shows car 1 still carrying the untouched starter beat; it withdraws
// on its own, like the undo offer. A saved song never has it offered, because
// its lanes are not the untouched starter.
//
// It also withdraws the moment the kid does anything else — an edit, or
// opening a tool panel. The chip is camera-anchored above every panel, and
// left standing it sat across the open My Voice panel's effect row and status
// line (seen on the preview, 2026-10-10). The rule is the undo offer's: an
// offer is for the moment it was made.
const STARTER_OFFER_MS = 9000;
let starterOffered = false;
let starterOfferTimer: ReturnType<typeof setTimeout> | undefined;
function withdrawStarterOffer(): void {
  if (!starterOfferTimer) return;
  clearTimeout(starterOfferTimer);
  starterOfferTimer = undefined;
  EventBus.emit("starter-withdrawn");
}
function maybeOfferStarterEmpty(sceneKey: string): void {
  if (starterOffered || sceneKey !== "WorkshopScene") return;
  if (!hasUntouchedStarter(activeLayers(getProject()))) return;
  starterOffered = true;
  EventBus.emit("starter-offered");
  starterOfferTimer = setTimeout(withdrawStarterOffer, STARTER_OFFER_MS);
}
EventBus.on("starter-clear", () => {
  withdrawStarterOffer();
  if (!hasUntouchedStarter(activeLayers(getProject()))) return;
  dispatchAll(startEmpty(), "Starter beat");
});
EventBus.on("workshop-open-tool", (toolId) => {
  if (toolId !== null) withdrawStarterOffer();
});
// Over a new car, or a changed beat, the chip would do nothing.
store.subscribe(() => {
  if (!hasUntouchedStarter(activeLayers(getProject()))) withdrawStarterOffer();
});

// ── Test bridge (dev-server only) ───────────────────────────────────────────
// The v2 Workshop view is a pure Phaser canvas, so e2e can't click its controls
// through the DOM. We expose the shared EventBus + a live Project getter + the
// last-ready scene so Playwright can drive the app the same way React does — but
// ONLY under the Vite dev server (`import.meta.env.DEV`), never in a build.
interface TestBridge {
  emit: <K extends keyof EventMap>(event: K, ...args: EventMap[K]) => boolean;
  getProject: () => Project;
  getScene: () => Phaser.Scene | null;
  // Test-only command dispatch — used to stage preconditions the v2 UI has no
  // EventBus path for (e.g. emptying the default-seeded train so the Map→Track
  // guard can fire). Goes through the same `dispatch` React uses; no new behavior.
  dispatch: (cmd: Command) => void;
  // Audio health probe: Tone context/transport state + master-output peak
  // (read off the diagnostic analyser). Lets e2e assert "samples actually
  // reached the destination", not just "the transport clock ran".
  audioDiag: () => ReturnType<ToneSoundPort["getAudioDiag"]>;
  // Absolute transport bar (-1 stopped) — lets a test bucket what it hears by
  // the bar the transport says is sounding, not by wall-clock guesswork.
  transportBar: () => number;
  // Whether the boot gesture completed (engine.start resolved) — distinguishes
  // "play refused because unbooted" from "transport started then died".
  engineStarted: () => boolean;
  // Recording probes: decoded length + peak |sample| of a held buffer. The
  // peak is how e2e proves a mic take is REAL AUDIO, not silently-empty (the
  // iOS session-flip bug's failure mode).
  bufferDuration: (bufferId: string) => number | null;
  bufferPeak: (bufferId: string) => number | null;
  // The song as the SPEAKERS would get it: one ride captured off the master
  // bus, as WAV bytes. The only probe that can hear a note being cut short;
  // every counter above reads "healthy" while that happens.
  renderSongWav: () => Promise<number[]>;
  // Dev/E2E snapshot of keyboard/gamepad focus state (ring coordinates & target).
  focusState: () => FocusState;
}
declare global {
  interface Window {
    __ibeetkidz_test__?: TestBridge;
    /** Production audio-health probe (see below) — read-only, opt-in. */
    __ibeetkidz_audio__?: { diag: () => ReturnType<ToneSoundPort["getAudioDiag"]> };
    /** `?storagecheck` edit hook for the iPad-simulator check (see below). */
    __ibeetkidz_storagecheck__?: { edit: () => void; tempo: () => number };
  }
}
if (import.meta.env.DEV && typeof window !== "undefined") {
  let lastScene: Phaser.Scene | null = null;
  EventBus.on("current-scene-ready", (scene) => {
    lastScene = scene;
    // The dev-only scene editor (`?edit`). This is the SINGLE reference to
    // `src/editor/` from outside it, and it is dynamic on purpose: nothing in
    // the production module graph names that chunk, so it cannot be bundled.
    // `tests/unit/architecture.test.ts` rule 6 asserts this stays the only one,
    // and `scripts/check-no-editor-in-dist.sh` fails the build if it leaks.
    // `?tune` (the game-config panel) rides the same import so the guard above
    // stays one line, not two.
    const params = new URLSearchParams(window.location.search);
    if (params.has("edit") || params.has("tune")) {
      void import("../editor/boot.ts").then((m) => {
        if (params.has("edit")) void m.attachEditor(scene);
        if (params.has("tune")) void m.attachTune();
      });
    }
  });
  window.__ibeetkidz_test__ = {
    emit: (event, ...args) => EventBus.emit(event, ...args),
    getProject,
    getScene: () => lastScene,
    dispatch: (cmd) => dispatch(cmd),
    audioDiag: () => toneSound.getAudioDiag(),
    transportBar: () => engine.getTransportBar(),
    engineStarted: () => engine.isStarted,
    bufferDuration: (bufferId) => toneSound.getBufferDuration(bufferId),
    bufferPeak: (bufferId) => toneSound.getBufferPeak(bufferId),
    renderSongWav: async () =>
      [...new Uint8Array(await (await engine.renderSong(getProject())).arrayBuffer())],
    focusState: () => getFocusState(),
  };
}

// Production audio-health probe: a desktop "no sound" report can't be debugged
// through the dev-only bridge on the live site, so `?audiodiag` in the URL
// exposes JUST the read-only diagnostics (context/transport state + master
// output peak). Open the live app with ?audiodiag, press play, then run
// `__ibeetkidz_audio__.diag()` in the console: masterPeak > 0 means samples
// are reaching the browser's output — silence beyond that point is the OS /
// output device, not the app.
if (
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).has("audiodiag")
) {
  window.__ibeetkidz_audio__ = { diag: () => toneSound.getAudioDiag() };
}

// `?storagecheck` only: lets the iPad-simulator check make the "one edit" of
// the report's instructions without driving the game canvas. The edit goes
// through the same dispatch and autosave a finger tap does.
if (
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).has("storagecheck")
) {
  window.__ibeetkidz_storagecheck__ = {
    edit: () => {
      const bpm = getProject().tempoBpm;
      dispatch({ type: "setTempo", bpm: bpm < MAX_BPM ? bpm + 1 : bpm - 1 });
    },
    tempo: () => getProject().tempoBpm,
  };
}

// `?perf`: the field recorder for lag that only happens on a real device. A
// no-op without the flag — see `perf-probe.ts`.
attachPerfProbe({
  audioDiag: () => toneSound.getAudioDiag(),
  songShape: () => {
    const p = getProject();
    const layers = p.parts.flatMap((part) => part.layers);
    return {
      tempoBpm: p.tempoBpm,
      trainCars: p.train.length,
      parts: p.parts.length,
      layers: layers.length,
      melodyLayers: layers.filter((l) => l.kind === "melody").length,
      clips: Object.keys(p.clips).length,
      recordings: Object.values(p.clips).filter((c) => c.source.kind === "recording").length,
      effectedClips: Object.values(p.clips).filter((c) => c.effects.length > 0).length,
    };
  },
  onScene: (listener) => { EventBus.on("current-scene-ready", listener); },
});

// Dispatch wrapper: mutate state, then reconcile the transport if a beat is
// playing so edits are heard immediately (mirrors the old main.ts behavior).
//
// It is also where "Undo everywhere" is honoured. EVERY command in the app
// passes through here, so classifying destruction at this one point (against
// `core/undoable.ts`) is what makes the promise hold for commands nobody has
// written yet — the alternative, remembering to offer undo at each of the ✕
// buttons, is a promise that decays with the next feature.
function dispatch(cmd: Command): void {
  const before = store.getSnapshot();
  store.dispatch(cmd);
  // Refused/no-op commands need neither an audio plan nor an undo offer.
  if (store.getSnapshot() === before) return;
  if (engine.isPlaying) {
    void engine.reconcile(getProject()).catch((err: unknown) => {
      console.warn("audio reconcile failed", err);
    });
  }
  const lost = offersUndo(cmd) ? lostBy(cmd) : null;
  if (lost) publishUndoOffer(lost);
  else if (commandHistoryPolicy(cmd) !== "navigation") withdrawUndoOffer();
}

/**
 * The BATCH arm of the same funnel: many commands, ONE history entry.
 *
 * Reach for this whenever a kid experiences something as a single action —
 * "Surprise me" is ~15 commands, and putting a sound in the car from the Sound
 * Pads is two (the clip, then the lane). Dispatched one at a time, undoing them
 * is one tap per command, which is not undo.
 *
 * `offer` is the words the "put it back" chip should show, for the rare
 * ADDITIVE batch that still deserves the offer because it rewrote the whole car
 * in one tap. Omit it and the batch behaves like every other non-destructive
 * command: it WITHDRAWS any standing offer, because a chip left up after an
 * unrelated edit would undo the wrong thing (`store.undo()` pops the last
 * entry, not the one the chip is talking about).
 */
function dispatchAll(cmds: readonly Command[], offer?: string): void {
  if (cmds.length === 0) return;
  const before = store.getSnapshot();
  store.dispatchAll(cmds);
  if (store.getSnapshot() === before) return;
  if (engine.isPlaying) {
    void engine.reconcile(getProject()).catch((err: unknown) => {
      console.warn("audio reconcile failed", err);
    });
  }
  if (offer) publishUndoOffer(offer);
  else withdrawUndoOffer();
}

// ── "I can't save your song" channel ────────────────────────────────────────
// `LocalStoragePort` throws `QuotaExceededError` from two places (saveProject,
// putBlob) and nothing anywhere caught it: both persist() call sites are
// `void persist()`, so a full device turned the rejection into an unhandled
// promise rejection and autosave silently stopped. Saving is also simply
// unavailable in Safari private mode. Neither is fatal — a kid should keep
// playing — so the failure is recorded here and surfaced once, in kid words.

export type StorageTrouble = "full" | "blocked";

/** What the notice is about, and the exact words to show.
 *
 *  The words travel WITH the reason rather than being looked up from the kind,
 *  because not every reason has copy this file can own: an unreadable or
 *  too-new save is described by the parse layer (`project-schema.ts`), which is
 *  the only place that knows *why* it could not be read. Carrying a
 *  `KidMessage` is what lets that copy reach a child instead of being flattened
 *  into a generic "I can't save here". */
interface Notice {
  readonly kind: StorageTrouble | "save";
  readonly copy: KidMessage;
}

let storageTrouble: Notice | null = null;
// Acknowledging a browser restriction lasts until a save succeeds. Autosave
// still attempts writes so a later permission change can recover saving.
let blockedNoticeDismissed = false;
const troubleListeners = new Set<() => void>();

function getStorageTrouble(): Notice | null {
  return storageTrouble;
}

function emitStorageTrouble(next: Notice | null): void {
  if (storageTrouble?.kind === next?.kind) return;
  storageTrouble = next;
  for (const listener of troubleListeners) listener();
}

/** Flag that saving is broken. "full" wins over "blocked" — a full device is
 *  the more actionable message and must not be downgraded by a later probe. */
export function reportStorageTrouble(kind: StorageTrouble): void {
  if (kind === "blocked" && blockedNoticeDismissed) return;
  if (storageTrouble?.kind === "full" && kind === "blocked") return;
  emitStorageTrouble({ kind, copy: TROUBLE_COPY[kind] });
}

/** Show the parse layer's own words for a save that could not be read — a
 *  corrupted one, or one written by a newer ibeetkidz. `StorageError` carries
 *  the `KidMessage`; this is the only thing that puts it on screen. */
export function reportSaveTrouble(copy: KidMessage): void {
  emitStorageTrouble({ kind: "save", copy });
}

const persistedBlobIds = new Set<string>();
let hasUnsavedChanges = false;
let persistInFlight: Promise<void> | null = null;
let persistQueued = false;

/** Reset the notice channel and its acknowledgement state. */
export function clearStorageTrouble(): void {
  if (autosaveTimer) {
    clearTimeout(autosaveTimer);
    autosaveTimer = undefined;
  }
  blockedNoticeDismissed = false;
  persistedBlobIds.clear();
  hasUnsavedChanges = false;
  persistQueued = false;
  emitStorageTrouble(null);
}

function subscribeStorageTrouble(onChange: () => void): () => void {
  troubleListeners.add(onChange);
  return () => {
    troubleListeners.delete(onChange);
  };
}

export function useStorageTrouble(): Notice | null {
  return useSyncExternalStore(
    subscribeStorageTrouble,
    getStorageTrouble,
    getStorageTrouble,
  );
}

// ── Boot-time environment probe ─────────────────────────────────────────────

export interface BootProbe {
  /** This browser can do Web Audio at all. False here is fatal to boot. */
  readonly audio: boolean;
  /** Saving works. False here is survivable — play on, just don't save. */
  readonly storage: boolean;
}

const PROBE_KEY = "ibeetkidz:probe";

/** Only checks that an AudioContext constructor EXISTS. We deliberately do not
 *  construct a throwaway one: iOS caps live contexts and `ToneSoundPort` owns
 *  the app's only one. A context that exists but refuses to start (blocked
 *  `resume`) is caught by BootGate's try/catch around `engine.start()`. */
function hasAudioContext(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as {
    AudioContext?: unknown;
    webkitAudioContext?: unknown;
  };
  return (
    typeof w.AudioContext === "function" ||
    typeof w.webkitAudioContext === "function"
  );
}

/** Safari private mode throws on `localStorage.setItem`, and a sandboxed frame
 *  throws on merely touching `indexedDB` — so both are probed inside try. */
function storageReachable(): boolean {
  let step: StorageStep = "probe-write";
  try {
    localStorage.setItem(PROBE_KEY, "1");
    recordStorageResult(step);
    step = "probe-remove";
    localStorage.removeItem(PROBE_KEY);
    recordStorageResult(step);
  } catch (err) {
    recordStorageResult(step, err);
    return false;
  }
  try {
    if (!globalThis.indexedDB) {
      recordStorageResult("probe-indexeddb", new Error("IndexedDB absent"));
      return false;
    }
    recordStorageResult("probe-indexeddb");
  } catch (err) {
    recordStorageResult("probe-indexeddb", err);
    return false;
  }
  return true;
}

/** Called from inside the boot gesture handler ONLY — never at module load, so
 *  the "nothing touches audio before the boot button" rule still holds. */
export function probeEnvironment(): BootProbe {
  return { audio: hasAudioContext(), storage: storageReachable() };
}

const BLOB_PROBE_ID = "ibeetkidz:probe";
const BLOB_PROBE_TIMEOUT_MS = 5000;

/** Prove the recording store can really commit a Blob, not just that
 *  `indexedDB` exists. Runs after audio has started (it must not delay the
 *  START gesture) and only records the outcome: songs live in localStorage, so
 *  a broken recording store is reported when a recording actually fails to
 *  save, not before. A hung open (a known WebKit failure) counts as failed. */
export async function probeBlobStore(): Promise<void> {
  // A slow answer is recorded as a Timeout, then overwritten by the real
  // outcome if one arrives, so the report tells "slow" from "hung".
  const timer = setTimeout(() => {
    const err = new Error("no answer from IndexedDB");
    err.name = "Timeout";
    recordStorageResult("probe-indexeddb", err);
  }, BLOB_PROBE_TIMEOUT_MS);
  try {
    await storage.putBlob(BLOB_PROBE_ID, new Blob([new Uint8Array(16)]));
    await storage.deleteBlob(BLOB_PROBE_ID);
    recordStorageResult("probe-indexeddb");
  } catch (err) {
    recordStorageResult("probe-indexeddb", err);
  } finally {
    clearTimeout(timer);
  }
}

async function runPersistPass(): Promise<void> {
  if (autosaveTimer) {
    clearTimeout(autosaveTimer);
    autosaveTimer = undefined;
  }
  let step: StorageStep = "save-recordings";
  try {
    const snapshot = store.getSnapshot();
    const project = snapshot.present;
    for (const clip of Object.values(project.clips)) {
      if (clip.source.kind === "recording") {
        const { bufferId } = clip.source;
        if (persistedBlobIds.has(bufferId)) continue;
        const blob = sound.getRecordingBlob(bufferId);
        if (blob) {
          try {
            await storage.putBlob(bufferId, blob);
          } catch (err) {
            if (err instanceof QuotaExceededError && storage.reclaimBlobs) {
              try {
                await storage.reclaimBlobs(snapshot);
              } catch (sweepErr) {
                console.warn("reclaimBlobs sweep failed before putBlob retry", sweepErr);
              }
              await storage.putBlob(bufferId, blob);
            } else {
              throw err;
            }
          }
          persistedBlobIds.add(bufferId);
        }
      }
    }
    // Blobs are the transaction's payload; the project index is its commit
    // point. Never publish an index that names audio we failed to persist.
    // Passing the whole history also lets the adapter collect recordings that
    // no reachable undo/redo state can restore.
    recordStorageResult(step);
    step = "save-project";
    await storage.saveProject(project, snapshot);
    recordStorageResult(step);
    const liveSnapshot = store.getSnapshot();
    if (liveSnapshot === snapshot) hasUnsavedChanges = false;
    blockedNoticeDismissed = false;
    if (storageTrouble?.kind === "blocked") emitStorageTrouble(null);
    // Housekeeping after the song is stored. It is not part of saving, so a
    // failure here must not tell the kid their song wasn't kept.
    step = "after-save";
    const liveRetained = reachableBlobIds(liveSnapshot, [liveSnapshot.present]);
    for (const id of persistedBlobIds) {
      if (!liveRetained.has(id)) persistedBlobIds.delete(id);
    }
    sound.pruneRecordings?.(liveRetained);
  } catch (err) {
    recordStorageResult(step, err);
    if (step === "after-save") {
      console.warn("cleanup after a successful save failed", err);
      return;
    }
    hasUnsavedChanges = true;
    // Autosave fires on a timer; it must never take the app down. Record the
    // failure instead so the kid finds out that saving stopped working.
    reportStorageTrouble(err instanceof QuotaExceededError ? "full" : "blocked");
  }
}

function persist(): Promise<void> {
  if (persistInFlight) {
    persistQueued = true;
    return persistInFlight;
  }
  const run = runPersistPass().finally(() => {
    persistInFlight = null;
    if (persistQueued && storageTrouble?.kind !== "full") {
      persistQueued = false;
      void persist();
    } else {
      persistQueued = false;
    }
  });
  persistInFlight = run;
  return run;
}

// Autosave: the Loop Stage is a thing you iterate on, so the jam should always
// be there next visit without the kid remembering to hit save. Debounce so a
// flurry of edits collapses into one write, but only so far: a child tapping
// without a pause would otherwise put the save off for as long as they play.
const AUTOSAVE_QUIET_MS = 800;
const AUTOSAVE_LATEST_MS = 3000;
let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
let firstUnsavedAt = 0;

/** A recording takes longer to store than a closing page allows, so it cannot wait. */
function hasUnsavedRecording(): boolean {
  return Object.values(store.getSnapshot().present.clips).some(({ source }) =>
    source.kind === "recording"
    && !persistedBlobIds.has(source.bufferId)
    && !!sound.getRecordingBlob(source.bufferId));
}

// The tab is closing, reloading or going behind another app, and may never run again.
// Without new recordings a save reaches localStorage before this handler returns.
// Capture, so it runs before the storage port drops its history key on the same event.
if (typeof window !== "undefined") {
  const saveBeforeLeaving = (): void => {
    if (hasUnsavedChanges && storageTrouble?.kind !== "full") void persist();
  };
  window.addEventListener("pagehide", saveBeforeLeaving, { capture: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveBeforeLeaving();
  });
}

store.subscribe(() => {
  if (!autosaveTimer) firstUnsavedAt = Date.now();
  hasUnsavedChanges = true;
  // Don't re-arm against a sink we already know is full. Without this the
  // debounce keeps firing every 800ms of editing, forever, retrying a write
  // that cannot succeed — an unbounded retry against a known-dead sink. The
  // notice is already on screen; dismissing it (clearStorageTrouble) is what
  // says "I made space", and that resumes autosave.
  //
  // Only "full" latches. "blocked" (private mode) is a property of the browser
  // session rather than something the kid can fix, and a cheap failed write
  // there costs nothing, so it keeps trying in case permission is granted.
  if (storageTrouble?.kind === "full") return;
  if (autosaveTimer) clearTimeout(autosaveTimer);
  const latest = Math.max(0, firstUnsavedAt + AUTOSAVE_LATEST_MS - Date.now());
  const wait = hasUnsavedRecording() ? 0 : Math.min(AUTOSAVE_QUIET_MS, latest);
  autosaveTimer = setTimeout(() => void persist(), wait);
});

/** Re-load the most recent saved project and rehydrate its recorded audio. */
export async function loadLast(): Promise<void> {
  const metas = await storage.listProjects().then((value) => {
    recordStorageResult("list-projects");
    return value;
  }, (err: unknown) => {
    recordStorageResult("list-projects", err);
    throw err;
  });
  if (metas.length === 0) return;
  const latest = [...metas].sort((a, b) => b.savedAt - a.savedAt)[0];
  if (!latest) return;
  // An unreadable or too-new save throws a StorageError carrying the parse
  // layer's own kid-legible words (S5/S6). Without this catch the child gets a
  // blank project and no explanation — the failure is typed and tested, but
  // never reaches a screen.
  let project: Project | null;
  try {
    project = await storage.loadProject(latest.id);
    recordStorageResult("load-project");
  } catch (err) {
    recordStorageResult("load-project", err);
    const copy = err instanceof StorageError ? err.kidMessage : undefined;
    if (copy) reportSaveTrouble(copy);
    else console.warn("could not load the last project", err);
    return;
  }
  if (!project) return;
  // Parsed project metadata is authoritative independently of optional audio
  // hydration. A single corrupt recording must not make the child's whole song
  // disappear behind the initial empty project.
  store.replace(initHistory(project));
  persistedBlobIds.clear();
  let failedRecordings = 0;
  let lastRecordingError: unknown;
  const recordingIds = new Set(Object.values(project.clips).flatMap((clip) =>
    clip.source.kind === "recording" ? [clip.source.bufferId] : [],
  ));
  // Start reads together so a stalled database costs one open timeout for
  // the entire song. Keep decoding one recording at a time.
  const recordings = await Promise.all([...recordingIds].map(async (id) =>
    ({ id, blob: await storage.getBlob(id) }),
  ));
  for (const { id, blob } of recordings) {
    if (!blob) {
      failedRecordings++;
      lastRecordingError ??= new Error(`missing recording ${id}`);
      continue;
    }
    try {
      await sound.rehydrate(id, blob);
      persistedBlobIds.add(id);
    } catch (err) {
      failedRecordings++;
      lastRecordingError ??= err;
      // Hydration is isolated per recording so valid siblings still wake up.
      // The clip metadata and persisted blob remain intact for a later reload.
      console.warn(`could not hydrate recording ${id}`, err);
    }
  }
  if (failedRecordings > 0) {
    recordStorageResult("load-recordings", lastRecordingError);
    reportSaveTrouble({
      title: "🎤 Some recorded sounds couldn't wake up.",
      body: "Your song is still here, though some voice clips may be quiet.",
    });
  } else {
    recordStorageResult("load-recordings");
  }
}

export interface AppApi {
  readonly sound: SoundPort;
  readonly rng: RngPort;
  readonly engine: AudioEngine;
  readonly store: Store;
  dispatch(cmd: Command): void;
  /** Many commands as ONE undo step. `offer` = the "put it back" chip's words,
   *  for an additive batch that still earns the offer (see the funnel). */
  dispatchAll(cmds: readonly Command[], offer?: string): void;
  undo(): void;
  redo(): void;
  save(): void;
  surprise(): void;
  getProject(): Project;
}

const api: AppApi = {
  sound,
  rng,
  engine,
  store,
  dispatch,
  dispatchAll,
  // Moving through history retires any standing offer. The chip hides itself
  // when TAPPED, but that is not the only way here — and a chip left standing
  // after an undo is worse than no chip: the history has already moved, so the
  // next tap would undo whatever came before the thing it claims to restore.
  undo: () => {
    store.undo();
    withdrawUndoOffer();
    if (engine.isPlaying) {
      void engine.reconcile(getProject()).catch((err: unknown) => {
        console.warn("audio reconcile failed", err);
      });
    }
  },
  redo: () => {
    store.redo();
    withdrawUndoOffer();
    if (engine.isPlaying) {
      void engine.reconcile(getProject()).catch((err: unknown) => {
        console.warn("audio reconcile failed", err);
      });
    }
  },
  save: () => void persist(),
  // ONE undo step, not fifteen. A surprise is ~15 commands and used to dispatch
  // them one at a time, so a kid who wanted their car back had to tap undo
  // fifteen times — which is not undo. It is the kid's single action, so it is
  // one history entry, and it gets the same "put it back" offer a deletion does
  // (the rare additive batch that earns one: it rewrites the whole car).
  surprise: () => {
    dispatchAll(
      [...generateBeat(rng, surpriseVoices()), { type: "setActiveMachine", machineId: "looper-stage" }],
      "Surprise",
    );
  },
  getProject,
};

// The scene-side "put it back" chip, answered here. Module scope rather than a
// component effect, matching the store subscription above: the offer can be
// tapped in any view, and this is the singleton that owns undo. It closes the
// last gap in "Forgiving UX. Undo everywhere" — the history stack, the store
// method and this API have all existed since v1 with no caller.
EventBus.on("undo-requested", () => api.undo());
EventBus.on("redo-requested", () => api.redo());

// The keyboard reaches the same two actions: Ctrl/⌘+Z undoes, Ctrl/⌘+Shift+Z
// and Ctrl+Y redo. Not while typing in a text box, which has its own undo.
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("input, textarea, [contenteditable='true']")) return;
    const key = e.key.toLowerCase();
    const isRedo = (key === "z" && e.shiftKey) || (key === "y" && !e.shiftKey);
    const isUndo = key === "z" && !e.shiftKey;
    if (!isUndo && !isRedo) return;
    e.preventDefault();
    if (isRedo) api.redo();
    else api.undo();
  });
}

const AppContext = createContext<AppApi>(api);

// The notice rides on the provider, not on a view, because saving can break at
// any moment in any view — autosave runs on a timer the whole session.
const TROUBLE_COPY: Record<StorageTrouble, { title: string; body: string }> = {
  full: {
    title: "💾 No more room!",
    body: "This device is full, so I can't keep your song.\nAsk a grown-up to make some space.",
  },
  blocked: {
    title: "💾 I can't save here.",
    body: "Your song won't be waiting next time — but you\ncan still play as much as you want!",
  },
};

const StorageNotice: FC = () => {
  const trouble = useStorageTrouble();
  if (!trouble) return null;
  const copy = trouble.copy;
  // The grown-up line: which operation failed and the browser's error name, so
  // a screenshot of the notice is enough to diagnose it.
  const why = trouble.kind === "save" ? null : latestStorageFailure();
  return (
    <div id="storage-notice" role="alert">
      <p className="storage-notice-title">{copy.title}</p>
      <p className="storage-notice-body">{copy.body}</p>
      {why && <p className="storage-notice-why">For grown-ups: {why}</p>}
      <button type="button" autoFocus onClick={() => {
        if (storageTrouble?.kind === "blocked") blockedNoticeDismissed = true;
        const wasFull = storageTrouble?.kind === "full";
        emitStorageTrouble(null);
        if (wasFull && hasUnsavedChanges) {
          if (autosaveTimer) clearTimeout(autosaveTimer);
          autosaveTimer = setTimeout(() => void persist(), 800);
        }
      }}>
        OK!
      </button>
    </div>
  );
};

export function AppProvider({ children }: { children: ReactNode }): ReactNode {
  return (
    <AppContext.Provider value={api}>
      {children}
      <StorageNotice />
      <StorageDiagnosticReport />
    </AppContext.Provider>
  );
}

export function useApp(): AppApi {
  return useContext(AppContext);
}

/** Subscribe to the current project (re-renders on any state change). */
export function useProject(): Project {
  return useSyncExternalStore(store.subscribe, getProject, getProject);
}
