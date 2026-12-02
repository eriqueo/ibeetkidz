// ─────────────────────────────────────────────────────────────────────────
// Core domain types for iBeetKidz.
//
// Invariant "everything is a clip": prebuilt sounds, recorded voice, drum
// patterns, and synth notes all reduce to a `Clip`. Machines produce Commands;
// ProjectState reduces Commands into a serializable Project; AudioEngine
// reconciles the live Web Audio graph to match the Project.
// ─────────────────────────────────────────────────────────────────────────

import type { ScaleId, KeyId } from "./scale.ts";
import type { InstrumentId } from "./instruments.ts";

/** Oscillator shape for melody lanes and the Magic Pad / theremin voice. */
export type ThereminWave = "sine" | "triangle" | "square" | "sawtooth";

/** Identifier for one of the effect presets a kid can stack onto a clip. */
export type EffectId =
  | "reverse"
  | "pitchUp"
  | "pitchDown"
  | "robot"
  | "echo"
  | "reverb"
  | "bitcrush"
  | "crazy"; // "make it crazy" = a curated random stack, seeded via RngPort

/** A non-destructive effect application. Effects are baked on apply (render-once),
 *  but the descriptor is retained so undo can reconstruct the source chain. */
export interface EffectDescriptor {
  readonly id: EffectId;
  /** 0..1 normalized intensity; meaning is effect-specific. */
  readonly amount: number;
}

/** Where a clip's audio data originated. */
export type ClipSource =
  | { readonly kind: "builtin"; readonly assetId: string }
  | { readonly kind: "recording"; readonly bufferId: string }
  | { readonly kind: "synth"; readonly note: string }; // e.g. "C4"

/** The one playable thing. Audio buffers live in the engine/storage, keyed by id;
 *  the Project only holds serializable references + the effect chain. */
export interface Clip {
  readonly id: string;
  readonly source: ClipSource;
  /** Ordered effect chain; rendered into a baked buffer on apply. */
  readonly effects: readonly EffectDescriptor[];
  /** Display color/label for the playful UI. */
  readonly color: string;
  readonly label: string;
  /** Snap-to-beat: when set, this clip is looped/trimmed to exactly this many
   *  whole beats (at the live tempo) when it plays, so a recorded take sits in
   *  the groove on Home. Absent = play the take at its natural length. */
  readonly loopBeats?: number;
}

/** Drum lanes toggle a sound on/off per step; melody lanes place a pitched
 *  note (a grid row) per step. Both share the Loop Stage timeline. */
export type LaneKind = "drum" | "melody";

/** How many sub-hits a `roll` packs into the start step (drum fills). 1 is the
 *  default and is represented by an ABSENT `roll` field, so the common case
 *  stays field-free (same "absent = default" convention as `swing`/`loopBeats`). */
export type Roll = 2 | 4;

/** A pitch-bend control point on a melody note (BeepBox's "pin", step-quantized
 *  and in-scale). `t` is the position within the note as a fraction of its
 *  length (0 = start, 1 = end); `row` is the scale-degree at that point, so a
 *  bend snaps to the scale (Magic Notes) by construction. The note's base `row`
 *  is the implicit pin at t=0; `pins` describe the path AFTER the start. */
export interface PitchPin {
  readonly t: number;
  readonly row: number;
}

/** The one placed note/hit behind BOTH melody and drum lanes ("everything is a
 *  note"). `row` is the melody scale-degree — Magic Notes maps it to an in-scale
 *  pitch at schedule time (`degreeToNote`); drum hits ignore it (row 0). */
export interface StepNote {
  /** Melody grid-row / scale degree; 0 for drum hits. Also the bend's t=0 pitch. */
  readonly row: number;
  /** Steps this note spans (sustain). >= 1; clamped to the bar end on edit. */
  readonly length: number;
  /** Sub-hits packed into the start step (a fill). Absent = a single hit.
   *  Mutually exclusive with `pins` (a note either rolls or bends, not both). */
  readonly roll?: Roll;
  /** Pitch-bend path after the start (melody only). Absent = a flat note (the
   *  default — no scheduler/UI change). Sorted by `t`, in-scale by construction. */
  readonly pins?: readonly PitchPin[];
}

/** One saved pattern for a lane (a BeepBox-style numbered variation). Holds the
 *  same per-step shape as the lane itself: `steps` for a drum lane, `notes` for
 *  a melody lane (the other is empty). The lane's LIVE pattern stays in
 *  `Layer.steps`/`notes`; `variations` only stashes the INACTIVE slots, so the
 *  scheduler + every note-edit reducer keep reading `steps`/`notes` unchanged. */
export interface LayerPattern {
  readonly steps: readonly (StepNote | null)[];
  readonly notes: readonly (readonly StepNote[])[];
}

/** A layer on the Stage — one looping/triggerable lane in the mix. */
export interface Layer {
  readonly id: string;
  readonly clipId: string;
  readonly volume: number; // 0..1
  readonly muted: boolean;
  /** "drum" → use `steps`; "melody" → use `notes`. */
  readonly kind: LaneKind;
  /** Drum lane: one hit (a `StepNote`) or `null` (rest) per step. Empty for
   *  melody lanes. (Was `boolean[]`; `null`/object preserve on/off truthiness.) */
  readonly steps: readonly (StepNote | null)[];
  /** Melody lane: the chord of notes sounding from each step (multiple = a
   *  chord). Empty inner array = a rest. Empty outer array for drum lanes. */
  readonly notes: readonly (readonly StepNote[])[];
  /** Melody timbre — legacy oscillator shape. Kept for back-compat and as the
   *  fallback when `instrument` is absent; new lanes set `instrument` instead. */
  readonly wave: ThereminWave;
  /** Melody instrument (richer voices than the four raw waves). Absent on lanes
   *  saved before instruments existed — `resolveInstrument` derives one from
   *  `wave` so they sound unchanged. Ignored by drum lanes. */
  readonly instrument?: InstrumentId;
  /**
   * WHICH instrument character made this lane — the workshop station's id
   * ("mic", "guitar", "magic", …). Optional: absent on every save written
   * before it existed, and the views fall back to guessing from the lane's
   * kind and clip, which is what they used to do all the time.
   *
   * It exists because that guess is not recoverable. Two different characters
   * produce identical lanes: Voice Keys and My Voice both make a melody lane
   * voiced by `voice:<buffer>`, and the Sound Pads and the Beat Maker both make
   * a drum lane over a built-in clip. And a third case is not even ambiguous,
   * just lossy — the violin character voices its lane with the `pluck` synth,
   * so a lane made by the alien with the violin came back as "keys". Eric
   * reported exactly that: "i chose the alien violin, the theremin wolf, and
   * the chipmunk, and bear with piano showed up on the car".
   *
   * The station is the kid's actual choice, so it is recorded rather than
   * reconstructed. `game/instrument-station.ts` owns the id → art mapping.
   */
  readonly station?: string;
  /** Per-lane echo send, 0..1 (0 = dry). */
  readonly echo: number;
  /** Per-lane tone/brightness, 0..1 (1 = fully open/bright, lower = darker). */
  readonly tone: number;
  /** Per-lane groove/swing, 0..1. Absent = inherit the song-level swing, so a
   *  lane only departs from the global groove once a kid tweaks it. */
  readonly swing?: number;
  /** Silliness knob 1 — wobble (chorus/vibrato depth), 0..1. Absent = dry. */
  readonly wobble?: number;
  /** Silliness knob 2 — crunch (bitcrush amount), 0..1. Absent = clean. */
  readonly crunch?: number;
  /** Numbered pattern variations (BeepBox "0-9"). The INACTIVE slots only — the
   *  live one is in `steps`/`notes`. Absent = a single-pattern lane (today). */
  readonly variations?: readonly LayerPattern[];
  /** Which slot the live pattern occupies in the full ordered list (active +
   *  variations). 0..variations.length. Absent = 0. Lets the chips number
   *  stably as a kid switches. */
  readonly patternIndex?: number;
}

/** The visual sprite type for a car. Purely cosmetic — picks which sprite is
 *  rendered in the Yard and on the Track, not the audio. */
export type CarType = "boxcar" | "tanker" | "hopper" | "flatcar";

export const CAR_TYPES: readonly CarType[] = [
  "boxcar",
  "tanker",
  "hopper",
  "flatcar",
];

/** One "car" of the Song Train: a full, independent loop (its own lanes). The
 *  default project has exactly one part — the Workshop edits it and it behaves
 *  like the single loop always did. `clips` and the musical settings stay
 *  song-wide on the Project; only `layers` live per-part. `parts` is the LIBRARY
 *  of built cars; the assembled song is `Project.train`. */
export interface Part {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  /** Visual sprite family (Yard/Track). Absent on pre-v2 saves → "boxcar". */
  readonly carType: CarType;
  readonly layers: readonly Layer[];
}

/** One slot in the assembled train — a placement of a `Part` in song order.
 *  References a Part by id and can be duplicated (the same part can appear in
 *  several slots). Each slot occupies exactly one bar of the song. */
export interface TrainCar {
  /** Unique per slot, minted by the UI when added (e.g. "inst_abc123"). */
  readonly instanceId: string;
  /** References a `Part.id`. */
  readonly partId: string;
  /** Tarp state — when true the car is silenced as it passes the signal. */
  readonly muted: boolean;
}

/** The serializable source of truth. Save/load round-trips this exactly. */
export type AppView = "map" | "workshop" | "yard" | "track";

/**
 * Persistence format version, stamped on every `Project`.
 *
 * A save WITHOUT this field is version 0 — the shape that shipped before the
 * format was versioned at all. It is migrated by the frozen `normalizeProject`
 * branch. A save carrying a version HIGHER than this build understands is
 * refused outright (`ParseError` code `"too-new"`), never guessed at: a kid's
 * song written by a newer app is not something an older app should half-read
 * and then overwrite. Every future format change gets a new numbered case in
 * `migrate`, never another structural sniff in the version-0 branch.
 *
 * Bumping this literal is deliberately load-bearing: `Project.schemaVersion` is
 * typed as the literal, so a bump breaks every place that mints a Project until
 * the migration for the new version exists.
 */
export const SCHEMA_VERSION = 1;

export interface Project {
  /** The format this Project is written in. Always `SCHEMA_VERSION` in memory;
   *  older values only ever exist inside a save file, on the way through
   *  `migrate`. */
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly id: string;
  readonly name: string;
  readonly tempoBpm: number;
  readonly clips: Readonly<Record<string, Clip>>;
  /** The LIBRARY of built cars (loops). At least one always exists; one car =
   *  today's single loop. Editing happens here (Workshop). */
  readonly parts: readonly Part[];
  /** The assembled song — Parts placed in order, one slot (bar) each. A car may
   *  appear in several slots (repeats = multiple slots). The train rides the
   *  oval on the Track and loops as a whole. */
  readonly train: readonly TrainCar[];
  /** Which car the Workshop is currently editing. */
  readonly activePartId: string;
  /** Song-level musical settings driving the melody lanes + groove. */
  readonly scaleId: ScaleId;
  readonly keyId: KeyId;
  /** Swing amount, 0..1 (0 = straight). */
  readonly swing: number;
  /** Id of the machine currently in focus. */
  readonly activeMachineId: string;
  /** Top-level navigation state. */
  readonly activeView: AppView;
}

/** Commands are the only way to mutate a Project. Pure reducers consume them,
 *  enabling undo/redo and deterministic tests. */
export type Command =
  | { readonly type: "addClip"; readonly clip: Clip }
  | { readonly type: "removeClip"; readonly clipId: string }
  | { readonly type: "applyEffect"; readonly clipId: string; readonly effect: EffectDescriptor }
  /** An ON/OFF switch: an effect the clip wears comes off, one it does not
   *  goes on — and at most `MAX_CLIP_EFFECTS` at once, the oldest giving way
   *  (Eric, 2026-10-05: "toggle on or off the effects … fine if you can only
   *  pick one or two"). Unlimited stacking turned the fourth tap into
   *  reverse+chipmunk+monster+robot mush. */
  | { readonly type: "toggleEffect"; readonly clipId: string; readonly effect: EffectDescriptor }
  // Remove one effect from a clip's chain by position (full FX editing: a kid can
  // re-open a recording later and peel an effect back off). No-op out of range.
  | { readonly type: "removeEffect"; readonly clipId: string; readonly index: number }
  | { readonly type: "renameClip"; readonly clipId: string; readonly label: string }
  | { readonly type: "setClipLoop"; readonly clipId: string; readonly loopBeats: number | null }
  | { readonly type: "addLayer"; readonly layer: Layer }
  | { readonly type: "removeLayer"; readonly layerId: string }
  // Reorder a lane within the active car: move it one slot toward the top (-1)
  // or bottom (+1). Lets a kid group drums together / put melody up top. No-op
  // (identity-stable) at the edges.
  | { readonly type: "moveLayer"; readonly layerId: string; readonly dir: -1 | 1 }
  | { readonly type: "setLayerVolume"; readonly layerId: string; readonly volume: number }
  | { readonly type: "toggleLayerMuted"; readonly layerId: string }
  | { readonly type: "toggleStep"; readonly layerId: string; readonly index: number }
  | { readonly type: "toggleNote"; readonly layerId: string; readonly index: number; readonly row: number }
  // Note model (length/roll). `row` picks the note within a step (drums pass 0).
  | { readonly type: "addNote"; readonly layerId: string; readonly index: number; readonly row: number; readonly length?: number }
  | { readonly type: "removeNote"; readonly layerId: string; readonly index: number; readonly row: number }
  | { readonly type: "resizeNote"; readonly layerId: string; readonly index: number; readonly row: number; readonly length: number }
  | { readonly type: "setRoll"; readonly layerId: string; readonly index: number; readonly row: number; readonly roll: 1 | Roll }
  // Pitch bend (melody only): set/move/clear control points on the note keyed by
  // its base `row`. `addPin` upserts a pin at fraction `t` targeting `toRow`.
  | { readonly type: "addPin"; readonly layerId: string; readonly index: number; readonly row: number; readonly t: number; readonly toRow: number }
  | { readonly type: "clearPins"; readonly layerId: string; readonly index: number; readonly row: number }
  // Tune a drum hit: its `row` doubles as a semitone pitch offset (drums have no
  // chord, so row is free). Melody lanes ignore this.
  | { readonly type: "tuneDrum"; readonly layerId: string; readonly index: number; readonly pitch: number }
  | { readonly type: "setLayerWave"; readonly layerId: string; readonly wave: ThereminWave }
  | { readonly type: "setLayerInstrument"; readonly layerId: string; readonly instrument: InstrumentId }
  | { readonly type: "setLayerEcho"; readonly layerId: string; readonly echo: number }
  | { readonly type: "setLayerTone"; readonly layerId: string; readonly tone: number }
  | { readonly type: "setLayerSwing"; readonly layerId: string; readonly swing: number }
  | { readonly type: "setLayerWobble"; readonly layerId: string; readonly wobble: number }
  | { readonly type: "setLayerCrunch"; readonly layerId: string; readonly crunch: number }
  | { readonly type: "setTempo"; readonly bpm: number }
  | { readonly type: "setScale"; readonly scaleId: ScaleId }
  | { readonly type: "setKey"; readonly keyId: KeyId }
  | { readonly type: "setSwing"; readonly swing: number }
  | { readonly type: "setActiveMachine"; readonly machineId: string }
  | { readonly type: "setActiveView"; readonly view: AppView }
  | { readonly type: "setActivePart"; readonly partId: string }
  // Car library (the Workshop). Cars are full independent loops. `addCar`
  // duplicates the active car into the library (the kid tweaks the copy) and
  // selects it; the rest target a car by id. Adding a car to the LIBRARY does
  // not place it in the song — that's `addToTrain` (the Yard).
  | { readonly type: "addCar"; readonly id: string; readonly carType?: CarType }
  | { readonly type: "selectCar"; readonly partId: string }
  | { readonly type: "renameCar"; readonly partId: string; readonly name: string }
  | { readonly type: "removeCar"; readonly partId: string }
  // Train assembly (the Yard). The train is the song: each TrainCar is one bar.
  // `instanceId` is minted by the UI so the add is a pure command.
  | { readonly type: "addToTrain"; readonly instanceId: string; readonly partId: string }
  | { readonly type: "removeFromTrain"; readonly instanceId: string }
  | { readonly type: "reorderTrain"; readonly instanceIds: readonly string[] }
  | { readonly type: "muteCar"; readonly instanceId: string; readonly muted: boolean }
  | { readonly type: "setCarType"; readonly partId: string; readonly carType: CarType }
  // Repaint a car. Colour is the channel a kid tells cars apart BY, so it is
  // chosen in the Workshop rather than only assigned at `addCar`. `color` must
  // be an entry of `CAR_COLORS` and must not already be on another car — see
  // the reducer for why one-colour-per-car is an invariant and not a nicety.
  | { readonly type: "setCarColor"; readonly partId: string; readonly color: string }
  // Per-lane numbered patterns (BeepBox 0-9). All target a lane on the active
  // car. `addPattern` copies the live pattern into a fresh slot and makes it
  // active; `selectPattern` swaps slot N live; `removePattern` drops slot N
  // (never below one). The live pattern always stays in the lane's steps/notes.
  | { readonly type: "addPattern"; readonly layerId: string }
  | { readonly type: "selectPattern"; readonly layerId: string; readonly index: number }
  | { readonly type: "removePattern"; readonly layerId: string; readonly index: number }
  // Duplicate a SPECIFIC car (not just the active one) into a fresh library car,
  // inserted right after the source in `parts`, and select the copy. `id` is the
  // new car's id (minted by the UI, like `addCar`).
  | { readonly type: "duplicateCar"; readonly partId: string; readonly id: string }
  // Copy a lane from the active car onto another car (Song Train: "send this
  // track to that car"). The copy keeps the same clip (clips are song-wide) but
  // gets `newLayerId` so the two cars diverge copy-on-write. No-op if the target
  // is the active car, is unknown, or already holds `newLayerId`.
  | {
      readonly type: "copyLayerToCar";
      readonly layerId: string;
      readonly targetPartId: string;
      readonly newLayerId: string;
    };

/** The most effects one recording wears at once (see `toggleEffect`). */
export const MAX_CLIP_EFFECTS = 2;
/** Maximum beat-snapped loop length on a clip. */
export const MAX_LOOP_BEATS = 64;

export const MIN_BPM = 40;
export const MAX_BPM = 220;
export const STEP_COUNT = 16;
/**
 * How many lanes one car may hold. THE SINGLE PRODUCER of that fact — the
 * Workshop grid derives `WORKSHOP_GRID_V2.maxLanes` from this rather than
 * restating it.
 *
 * It used to be 8 while the chalkboard drew 6, which is two producers of one
 * number, and the gap between them was reachable: lanes 7 and 8 existed in the
 * model, were SCHEDULED and audible (`AudioEngine.scheduleLayers` walks
 * `part.layers`, not the grid's sliced view), but had no row and therefore no ✕
 * — a kid heard a sound they could neither see nor delete. Past 8 the reducer
 * then stole the oldest lane outright.
 *
 * 6 is the real constraint: it is what the slate can show at a tappable cell
 * size. Adding a 7th is now REFUSED, not absorbed, so a lane the UI cannot
 * represent is unconstructible rather than merely discouraged.
 */
export const MAX_LAYERS = 6;
/** Numbered pattern slots a single lane can hold (BeepBox-style 1-9). */
export const MAX_PATTERNS = 9;
/**
 * Cap on Song-Train cars (loops). Keeps the strip + loop track a sane width.
 *
 * TEN, matching `CAR_COLORS` exactly: every car in a full yard wears a colour
 * no other car has, and every chip on the Workshop's paint rack is a car slot.
 * The cap and the palette are the same fact, so they must not be two numbers —
 * at 12 cars against 10 colours, two cars would have to share a colour, which
 * is precisely what the rack's "tap your colour to open that car" gesture
 * cannot express.
 */
export const MAX_CARS = 10;
