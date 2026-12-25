import { FC, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApp, useProject } from "../app/context.tsx";
import { activeLayers, activePart, makeLayer, nextRecordingLabel } from "../core/project-state.ts";
import {
  STEP_COUNT,
  MAX_CLIP_EFFECTS,
  type CarType,
  type LaneKind,
  type EffectId,
  type ThereminWave,
  type Clip,
  type Command,
} from "../core/types.ts";
import { MELODY_ROWS, degreeToNote } from "../core/scale.ts";
import {
  voiceInstrumentId,
  resolveInstrument,
  isVoiceInstrument,
  INSTRUMENTS,
  DEFAULT_INSTRUMENT,
  type InstrumentId,
} from "../core/instruments.ts";
import { laneSprite, riderSprite, stationLabel, stationVoice } from "../game/instrument-station.ts";
import { laneColor, laneGroup } from "../core/lane-color.ts";
import { carLiveries } from "../core/car-identity.ts";
import { BUILTIN_SOUNDS, getBuiltin, isOffered, type BuiltinSound } from "../core/sound-catalog.ts";
import { PhaserScene, SceneNotice, VIEW_OVERLAY } from "./PhaserScene.tsx";
import { EventBus } from "../game/EventBus.ts";
import { WORKSHOP_GRID_V2 } from "../game/scene-layout.ts";
import { WorkshopScene, type WorkshopCrewMember, type WorkshopModel } from "../game/scenes/WorkshopScene.ts";
import { type ToolModel } from "../game/tool-panels.ts";
import { soundIconFrame } from "../game/ui-sprites.ts";

type RecPhase = "idle" | "opening" | "recording" | "stopping";
/** Hold-to-record, plus what small children do instead: "tapped" is a press let go
 *  before the mic opened, "latched" a mic left on by a tap until the next tap. */
type HoldPhase = "idle" | "opening" | "tapped" | "recording" | "latched" | "stopping";
/** A press shorter than this is a tap, not a hold. */
const TAP_MS = 400;
/** A second tap this soon is excitement, not "stop" — the take would be empty. */
const TAP_SETTLE_MS = 500;
/** A take started by a tap ends by itself, in case the child wanders off. */
const TAP_TAKE_MS = 10_000;
const VOICE_HINT = "Tap or hold the button to record!";
const KEYS_HINT = "Tap or hold the button and sing one sound!";

let carSeq = 0;
const newCarId = (): string => `car-${Date.now().toString(36)}-${carSeq++}`;
let entitySeq = 0;
const uniqueId = (prefix: string): string => `${prefix}-${Date.now()}-${++entitySeq}`;

/** How many lanes a car holds — one number now, derived twice over from
 *  `MAX_LAYERS`. The reducer REFUSES past it, so this is no longer a guard that
 *  has to be remembered at each of the ten `addLayer` call sites; it is here
 *  only so a panel can TELL the kid the car is full before they tap. */
const VISIBLE_LANE_CAP = WORKSHOP_GRID_V2.maxLanes;

/**
 * The clip/lane id a built-in sound occupies inside a car.
 *
 * Drums deliberately reuse the Beat Maker's `beat-<assetId>` id: the two tools
 * are two doors into the same lane, so tapping "Boom" on the pads and then
 * opening the Beat Maker shows the Boom row with the hit already on it, rather
 * than two lanes playing the same drum. Tones have no Beat Maker row, so they
 * get their own namespace.
 */
const builtinLaneId = (s: BuiltinSound): string =>
  s.recipe.kind === "drum" ? `beat-${s.assetId}` : `pad-${s.assetId}`;

/** A drum lane that sounds once at the top of the bar — i.e. one that LOOPS.
 *  Same starter shape `onVoiceSend` / `onMagicSend` use. */
function firstStepOnly(): boolean[] {
  const steps = new Array<boolean>(STEP_COUNT).fill(false);
  steps[0] = true;
  return steps;
}

export const Workshop: FC = () => {
  const { dispatch, dispatchAll, engine, sound, rng, getProject, surprise } = useApp();
  const project = useProject();
  const part = activePart(project);
  const layers = activeLayers(project);

  const sceneRef = useRef<WorkshopScene | null>(null);
  const [openTool, setOpenTool] = useState<string | null>(null);
  const [selectedLayer, setSelectedLayer] = useState<string | null>(null);
  // The full car that last turned a sound away. A new object each time, so each try answers.
  const [refusal, setRefusal] = useState<{ readonly partId: string } | null>(null);

  // Per-tool transient view state (the takes being shaped + status lines).
  const [voiceClipId, setVoiceClipId] = useState<string | null>(null);
  const [voiceStatus, setVoiceStatus] = useState(VOICE_HINT);
  const [keysClipId, setKeysClipId] = useState<string | null>(null);
  const [keysStatus, setKeysStatus] = useState(KEYS_HINT);
  const [magicClipId, setMagicClipId] = useState<string | null>(null);
  const [magicRecording, setMagicRecording] = useState(false);
  const [magicWave, setMagicWave] = useState<ThereminWave>("triangle");
  const [magicStatus, setMagicStatus] = useState("Drag your finger to play!");
  const [editMelodyId, setEditMelodyId] = useState<string | null>(null);

  const projectRef = useRef(project);
  projectRef.current = project;
  const voiceClipRef = useRef(voiceClipId); voiceClipRef.current = voiceClipId;
  const keysClipRef = useRef(keysClipId); keysClipRef.current = keysClipId;
  const magicClipRef = useRef(magicClipId); magicClipRef.current = magicClipId;
  const magicPhase = useRef<RecPhase>("idle");
  const magicGeneration = useRef(0);
  const editMelodyRef = useRef(editMelodyId); editMelodyRef.current = editMelodyId;
  // One microphone, so one phase for both record buttons. `micTake` numbers the takes:
  // anything still pending for an older number must leave the current one alone.
  const micPhase = useRef<HoldPhase>("idle");
  const micTake = useRef(0);
  const [micOpen, setMicOpen] = useState(false);
  // A take is running or being stored, on any recorder. Closing now would lose it.
  const [taking, setTaking] = useState(false);

  const liveries = useMemo(() => carLiveries(project.parts), [project.parts]);

  // Sequencer model (the boxcar grid) — unchanged from Phase 3.
  const model = useMemo<WorkshopModel>(() => ({
    lanes: layers.map((layer) => {
      const clip = project.clips[layer.clipId];
      const cells = Array.from({ length: STEP_COUNT }, (_, i) =>
        layer.kind === "drum" ? layer.steps[i] != null : (layer.notes[i]?.length ?? 0) > 0,
      );
      // The lane's picture: the CHARACTER THE KID TAPPED, recorded on the lane
      // at creation (`Layer.station`). Lanes made before that field existed
      // fall back to their family's picture — one guess, in one place, instead
      // of the five-branch ladder that used to live here and got the violin,
      // Voice Keys and the Sound Pads wrong.
      const icon = laneSprite(layer.station, laneGroup(layer.kind, clip));
      // A BADGE for the sound itself. Eight drum lanes all show the same frog
      // with the same kit, so on the board there was no way to tell the kick
      // row from the cymbal row — Eric's report. The built-in catalogue already
      // names every sound with an emoji; that is the badge.
      const builtin = clip?.source.kind === "builtin"
        ? BUILTIN_SOUNDS.find((s) => s.assetId === (clip.source as { assetId: string }).assetId)
        : undefined;
      const melodyInst = layer.kind === "melody" ? layer.instrument : undefined;
      const label = builtin?.emoji
        ?? (melodyInst && isVoiceInstrument(melodyInst) ? "🎤" : undefined)
        ?? (melodyInst ? INSTRUMENTS.find((i) => i.id === melodyInst)?.emoji : undefined)
        ?? (clip?.source.kind === "recording" ? "🎤" : undefined)
        ?? (layer.kind === "drum" ? "🥁" : "🎵");
      // …but only worth drawing when the picture alone cannot tell two lanes
      // apart, i.e. for the built-in sounds that share one character.
      const badge = builtin ? builtin.emoji : null;
      return { id: layer.id, label, badge, badgeIcon: soundIconFrame(builtin?.assetId), icon, color: laneColor(layer.kind, clip), kind: layer.kind, cells, muted: layer.muted ?? false };
    }),
    // The crew: ONE character per instrument, not one per lane (`riderSprite`
    // is the collapse rule, shared with the Track). Every percussion
    // character's tap opens the one drum grid; each melody character's tap
    // opens ITS editor.
    crew: (() => {
      const crew: WorkshopCrewMember[] = [];
      for (const layer of layers.slice(0, VISIBLE_LANE_CAP)) {
        const clip = project.clips[layer.clipId];
        const key = riderSprite(layer.station, layer.kind, laneGroup(layer.kind, clip));
        if (crew.some((c) => c.key === key)) continue;
        crew.push(
          layer.kind === "drum"
            ? { key, action: { kind: "percussion" } }
            : { key, action: { kind: "melody", layerId: layer.id } },
        );
      }
      return crew;
    })(),
    carType: part.carType,
    carName: part.name,
    livery: liveries.get(part.id) ?? 0,
    colorOwners: project.parts
      .filter((p) => p.id !== part.id)
      .map((p) => ({
        color: p.color,
        partId: p.id,
        number: (liveries.get(p.id) ?? 0) + 1,
        carType: p.carType,
      })),
    selectedLayerId: selectedLayer,
    tempoBpm: project.tempoBpm,
    carCount: project.parts.length,
  }), [layers, project.clips, part.carType, part.name, part.id, project.parts, liveries, selectedLayer, project.tempoBpm]);

  // Tool-panel model — derived from the store + the transient take state above.
  const toolModel = useMemo<ToolModel>(() => {
    const onHome = (id: string | null): boolean => (id ? layers.some((l) => l.id === id) : false);
    const has = (id: string | null): boolean => !!(id && project.clips[id]);
    // Sound Pads: the sound LIBRARY. Every built-in sound plus the newest shelf
    // of recordings — this panel is the only place an earlier take is reachable
    // at all (the tools that made them only offer the take just recorded).
    //
    // `inCar` is what makes a pad tap legible: the pad shows whether that sound
    // is already a lane in THIS car, so the outcome is visible on the control the
    // kid pressed, not only on the chalkboard the panel is covering.
    const inCar = new Set(layers.map((l) => l.clipId));
    const recordings = Object.values(project.clips).filter((c) => c.source.kind === "recording");
    const pads = [
      // A drum no longer offered still shows while it is IN this car, so an
      // older song's lane keeps its pad (and its way out).
      ...BUILTIN_SOUNDS.filter((s) => isOffered(s) || inCar.has(builtinLaneId(s))).map((s) => {
        const laneId = builtinLaneId(s);
        return {
          id: `builtin:${s.assetId}`,
          label: s.label,
          emoji: s.emoji,
          color: s.color,
          group: s.recipe.kind === "drum" ? ("drum" as const) : ("tone" as const),
          badge: "",
          inCar: inCar.has(laneId),
        };
      }),
      // Newest last, matching insertion order — a kid looks for the thing they
      // just made at the end of their own shelf. `PADS_PER_SHELF` in the panel
      // is what stops an enthusiastic session from shrinking every pad to a
      // speck; the clips themselves are never dropped.
      ...recordings.map((c, i) => ({
        id: `clip:${c.id}`,
        label: c.label || "My Sound",
        emoji: "🎤",
        color: c.color,
        group: "voice" as const,
        // Recordings all share the voice family's gold, per `lane-color.ts`
        // ("colour = kind, never a random per-clip swatch"), so the thing that
        // tells one of a kid's five takes from another is a big numeral —
        // numbers being legible to a child well before words are.
        badge: String(i + 1),
        inCar: inCar.has(c.id),
      })),
    ];
    // The percussion editor's rows ARE the car's drum lanes — same cells, same
    // ids, same badge emojis as the chalkboard, one producer for both.
    const percussion = {
      rows: layers
        .filter((l) => l.kind === "drum")
        .map((l) => {
          const clip = project.clips[l.clipId];
          const builtin = clip?.source.kind === "builtin"
            ? BUILTIN_SOUNDS.find((s) => s.assetId === (clip.source as { assetId: string }).assetId)
            : undefined;
          return {
            id: l.id,
            emoji: builtin?.emoji ?? (clip?.source.kind === "recording" ? "🎤" : "🥁"),
            icon: soundIconFrame(builtin?.assetId),
            color: laneColor(l.kind, clip),
            cells: Array.from({ length: STEP_COUNT }, (_, i) => l.steps[i] != null),
            muted: l.muted ?? false,
          };
        }),
      canAdd: layers.length < VISIBLE_LANE_CAP,
    };
    const keyLabels = Array.from({ length: MELODY_ROWS }, (_, row) =>
      degreeToNote(project.scaleId, project.keyId, row).replace(/\d/, ""));
    const editLayer = layers.find((layer) => layer.id === editMelodyId && layer.kind === "melody");
    const melodyCells = Array.from({ length: MELODY_ROWS }, (_, degree) =>
      Array.from({ length: STEP_COUNT }, (_, step) => editLayer?.notes[step]?.some((n) => n.row === degree) ?? false));
    return {
      taking,
      voice: { recording: micOpen, hasClip: has(voiceClipId), status: voiceStatus, effects: voiceClipId ? (project.clips[voiceClipId]?.effects.map((e) => e.id) ?? []) : [], onHome: onHome(voiceClipId) },
      keys: { recording: micOpen, hasClip: has(keysClipId), status: keysStatus, keyLabels, onHome: onHome(keysClipId) },
      pads,
      padsFull: layers.length >= VISIBLE_LANE_CAP,
      percussion,
      magic: { recording: magicRecording, hasClip: has(magicClipId), onHome: onHome(magicClipId), status: magicStatus, wave: magicWave },
      melody: {
        active: !!editLayer,
        title: editLayer ? (project.clips[editLayer.clipId]?.label ?? "Melody") : "Melody",
        keyLabels,
        cells: melodyCells,
        doubles: Array.from({ length: MELODY_ROWS }, (_, degree) =>
          Array.from({ length: STEP_COUNT }, (_, step) =>
            editLayer?.notes[step]?.some((n) => n.row === degree && (n.roll ?? 1) > 1) ?? false)),
        wobble: editLayer?.wobble ?? 0,
        crunch: editLayer?.crunch ?? 0,
        volume: editLayer?.volume ?? 1,
      },
    };
  }, [project, layers, voiceClipId, voiceStatus, keysClipId, keysStatus, magicClipId, magicRecording, magicWave, magicStatus, editMelodyId, micOpen, taking]);

  // Undo can remove the lane an open editor was pointing at.
  const activeTool = openTool === "melody-editor" && !toolModel.melody.active ? null : openTool;
  const showCarFull = !activeTool && part.id === refusal?.partId && layers.length >= VISIBLE_LANE_CAP;
  useEffect(() => {
    if (!refusal) return;
    if (showCarFull) EventBus.emit("point-at", "workshop-control:btn-newcar");
    else setRefusal(null);
  }, [showCarFull, refusal]);

  const modelRef = useRef(model); modelRef.current = model;
  const toolModelRef = useRef(toolModel); toolModelRef.current = toolModel;

  const handleSceneReady = useCallback((scene: import("phaser").Scene) => {
    sceneRef.current = scene as WorkshopScene;
    sceneRef.current.setModel(modelRef.current);
    sceneRef.current.setToolModel(toolModelRef.current);
    // A finger holding the record button can't be meaning to leave.
    sceneRef.current.setCanDismiss(() => !["opening", "recording"].includes(micPhase.current));
  }, []);

  useEffect(() => { sceneRef.current?.setModel(model); }, [model]);
  useEffect(() => { sceneRef.current?.setToolModel(toolModel); }, [toolModel]);

  // A take already stopping has let go of the mic and is kept. `cancelRecording` also
  // owns the getUserMedia race where permission resolves after this.
  const abandonTake = useCallback((): void => {
    if (micPhase.current === "idle" || micPhase.current === "stopping") return;
    micTake.current++;
    micPhase.current = "idle";
    setMicOpen(false);
    setVoiceStatus(VOICE_HINT);
    setKeysStatus(KEYS_HINT);
    sound.cancelRecording();
  }, [sound]);

  // Open/close the Phaser tool panel; release the mic and theremin whenever a tool closes,
  // however it closes: DONE, PUT IN CAR, or leaving the Workshop.
  useEffect(() => {
    sceneRef.current?.setActiveTool(activeTool);
    const generation = magicGeneration.current;
    return () => {
      sound.thereminOff();
      abandonTake();
      setTaking(false);
      if (activeTool === "theremin-xy") {
        magicGeneration.current = generation + 1;
        magicPhase.current = "idle";
        sound.cancelPerformanceRecording();
        setMagicRecording(false);
        setMagicStatus("Drag your finger to play!");
      }
    };
  }, [activeTool, sound, abandonTake]);

  // Build this car's voices while the kid is still looking at it, so the
  // first PLAY does not freeze on them — the same rehearsal the Track runs
  // before Ride (roadmap "Full-car feedback and first-play polish"). A failed
  // rehearsal costs nothing: PLAY builds whatever is missing, as it always did.
  useEffect(() => {
    engine.rehearse(projectRef.current, "loop").catch(() => undefined);
  }, [engine]);

  // Sweep the sequencer playhead — one getTransportStep read/frame.
  useEffect(() => {
    let raf = 0;
    const tick = (): void => {
      sceneRef.current?.setPlayhead(sound.getTransportStep(STEP_COUNT));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [sound]);

  // ── Phaser (scene + tool panels) → audio/state, across the EventBus ──────────
  useEffect(() => {
    // Sequencer grid + transport (Phase 3).
    const onCell = ({ layerId, stepIndex }: { layerId: string; stepIndex: number; on: boolean }): void => {
      const project = getProject();
      const layer = activeLayers(project).find((l) => l.id === layerId);
      if (!layer) return;
      if (layer.kind !== "drum") {
        dispatch({ type: "toggleNote", layerId, index: stepIndex, row: 0 });
        return;
      }
      const adding = layer.steps[stepIndex] === null;
      dispatch({ type: "toggleStep", layerId, index: stepIndex });
      const clip = project.clips[layer.clipId];
      if (adding && !engine.isPlaying && !layer.muted && layer.volume > 0 && clip?.source.kind === "builtin") {
        sound.play(clip, layer.volume);
      }
    };
    const onInstrument = (kind: LaneKind, assetId: string): void => {
      const catalog = getBuiltin(assetId);
      if (!catalog) return;
      const clipId = uniqueId(`workshop-${assetId}`);
      const layerId = uniqueId(`layer-${assetId}`);
      if (!projectRef.current.clips[clipId]) {
        dispatch({ type: "addClip", clip: { id: clipId, source: { kind: "builtin", assetId }, effects: [], color: catalog.color, label: catalog.label } });
      }
      dispatch({ type: "addLayer", layer: makeLayer({ id: layerId, clipId, kind, ...(kind === "melody" ? { wave: "triangle" } : {}) }) });
      sound.play({ id: clipId, source: { kind: "builtin", assetId }, effects: [], color: catalog.color, label: catalog.label });
    };
    const onCarColor = (color: string): void =>
      dispatch({ type: "setCarColor", partId: activePart(projectRef.current).id, color });
    const onSelect = (layerId: string): void => setSelectedLayer(layerId);
    const onPlay = (): void => {
      void engine.playLoop(projectRef.current).catch((err: unknown) => {
        console.warn("audio playback failed", err);
      });
    };
    // LOOP hears the car you are working on, alone. `playCarLoop` has existed in
    // the engine since the v2 data model landed and had no caller at all — the
    // Tiled LOOP button was authored to emit `transport-play("loop")`, i.e. the
    // exact same event as PLAY, so the two buttons were the same button.
    const onLoopCar = (): void => {
      void engine.playCarLoop(activePart(projectRef.current).id, projectRef.current).catch(
        (err: unknown) => { console.warn("audio playback failed", err); },
      );
    };
    const onStop = (): void => engine.stop();
    const onTogglePlay = (): void => {
      if (engine.isPlaying) onStop();
      else onPlay();
    };
    const onTempo = (delta: number): void => {
      const bpm = Math.max(40, Math.min(220, projectRef.current.tempoBpm + delta));
      dispatch({ type: "setTempo", bpm });
      engine.setTempo(bpm);
    };
    const onToolClosed = (): void => { setOpenTool(null); setEditMelodyId(null); };

    // Painted toolbar and board actions open their named tool panel. The
    // conductor's Tiled object emits the separate whole-board intent directly;
    // SOUNDS on that board is the route into the recording library.
    const onOpenTool = (toolId: string | null): void =>
      setOpenTool((cur) => (cur === toolId ? null : toolId));
    // Three-Zone top-bar nav plaques (btn-map / btn-sendtoyard).
    const onNavMap = (): void => dispatch({ type: "setActiveView", view: "map" });
    const onNavYard = (): void => dispatch({ type: "setActiveView", view: "yard" });
    // NEW CAR on an ALREADY-EMPTY car is not a new car — it is the car you are
    // looking at. Minting a second empty one spent a livery colour on nothing
    // (the rack crossed it off, which is Eric's report), put a car with no
    // sound in the Yard, and left the kid on a bench identical to the one they
    // just left. A car type still applies: that IS a change to this car.
    const onNewCar = (carType?: CarType): void => {
      const here = activePart(getProject());
      if (here.layers.length === 0) {
        if (carType && carType !== here.carType) dispatch({ type: "setCarType", partId: here.id, carType });
        return;
      }
      dispatch(carType ? { type: "addCar", id: newCarId(), carType } : { type: "addCar", id: newCarId() });
    };
    // A paint chip another car wears: put that car on the bench.
    const onOpenCar = (partId: string): void => {
      dispatch({ type: "setActivePart", partId });
      setSelectedLayer(null);
      setEditMelodyId(null);
      setOpenTool(null);
    };
    const onSurprise = (): void => surprise();
    // SEND TO YARD: the scene runs the slide-out; we voice a two-tone train
    // whistle when it starts (procedural — no binary audio) and travel to the
    // Yard when the car has departed (it's already in the palette there).
    const onSendToYard = (): void => {
      sound.previewNote("A4", "organ");
      sound.previewNote("C#5", "organ");
    };
    const onCarDeparted = (): void => dispatch({ type: "setActiveView", view: "yard" });

    // Grid row buttons: delete a lane, or open the piano-roll for a melody lane.
    const onLayerMuted = (layerId: string): void => dispatch({ type: "toggleLayerMuted", layerId });
    const onLayerDelete = (layerId: string): void => {
      dispatch({ type: "removeLayer", layerId });
      setSelectedLayer((s) => (s === layerId ? null : s));
      if (editMelodyRef.current === layerId) { setEditMelodyId(null); setOpenTool((o) => (o === "melody-editor" ? null : o)); }
    };
    const onEditMelody = (layerId: string): void => { setEditMelodyId(layerId); setOpenTool("melody-editor"); };
    // Guitar/Piano (and any synth melody instrument): make a fresh melody lane
    // voiced by that synth, seed a gentle starter melody so it's immediately
    // playable, then open the note editor on it.
    const onAddMelody = (station: string): void => {
      const current = getProject();
      if (activeLayers(current).length >= VISIBLE_LANE_CAP) {
        setRefusal({ partId: activePart(getProject()).id });
        return;
      }
      // The payload is the CHARACTER, and its synth is looked up — the violin's
      // is `pluck`, so passing the synth through (as this used to) threw away
      // which of the three the kid tapped.
      const instrument = stationVoice(station) ?? DEFAULT_INSTRUMENT;
      const clipId = uniqueId(`clip-melody-${station}`);
      const layerId = uniqueId(`layer-melody-${station}`);
      // Named after the CHARACTER, not the synth: a violin lane titled "Pluck"
      // names the voice the kid never picked.
      const label = stationLabel(station) ?? "Melody";
      const notes: (number[] | null)[] = Array.from({ length: STEP_COUNT }, () => null);
      ([[0, 0], [4, 2], [8, 4], [12, 2]] as const).forEach(([i, row]) => { notes[i] = [row]; });
      dispatchAll([
        { type: "addClip", clip: { id: clipId, source: { kind: "builtin", assetId: "note-do" }, effects: [], color: "#06d6a0", label } },
        { type: "addLayer", layer: makeLayer({ id: layerId, clipId, kind: "melody", instrument, station, notes }) },
      ]);
      setSelectedLayer(layerId);
      setEditMelodyId(layerId);
      setOpenTool("melody-editor");
    };
    const onMelodyToggle = (step: number, row: number): void => {
      const id = editMelodyRef.current;
      if (!id) return;
      const layer = activeLayers(getProject()).find((l) => l.id === id);
      if (!layer) return;
      const wasOn = layer.notes[step]?.some((n) => n.row === row) ?? false;
      dispatch({ type: "toggleNote", layerId: id, index: step, row });
      if (!wasOn) {
        const p = getProject();
        sound.previewNote(degreeToNote(p.scaleId, p.keyId, row), resolveInstrument(layer.instrument, layer.wave));
      }
    };
    // Instrument editor (AR-016): ×2 toggles an existing note's double-beat
    // roll; the deck knobs/fader write straight onto the lane being edited.
    // While ×2 is armed a cell cycles single → doubled → GONE. It used to cycle
    // single → doubled → single, which meant that with the lever on there was
    // no way at all to remove a note — and the switch's plaque says OFF in the
    // art whichever way it is thrown (AR-026), so a kid could be stuck in that
    // mode without knowing it. Eric was. The editor now also disarms the lever
    // every time it opens; this is the other half, so being armed can never
    // take the delete away.
    const onMelodyDouble = (step: number, row: number): void => {
      const id = editMelodyRef.current;
      if (!id) return;
      const layer = activeLayers(getProject()).find((l) => l.id === id);
      const note = layer?.notes[step]?.find((n) => n.row === row);
      if (!note) return;
      if ((note.roll ?? 1) > 1) dispatch({ type: "removeNote", layerId: id, index: step, row });
      else dispatch({ type: "setRoll", layerId: id, index: step, row, roll: 2 });
    };
    const onLaneWobble = (value: number): void => {
      const id = editMelodyRef.current;
      if (id) dispatch({ type: "setLayerWobble", layerId: id, wobble: value });
    };
    const onLaneCrunch = (value: number): void => {
      const id = editMelodyRef.current;
      if (id) dispatch({ type: "setLayerCrunch", layerId: id, crunch: value });
    };
    const onLaneVolume = (value: number): void => {
      const id = editMelodyRef.current;
      if (id) dispatch({ type: "setLayerVolume", layerId: id, volume: value });
    };
    /** The lane's own voice + note, for the deck's audible answers. */
    const editVoice = (): { note: string; instrument: InstrumentId; volume: number } | null => {
      const id = editMelodyRef.current;
      if (!id) return null;
      const p = getProject();
      const layer = activeLayers(p).find((l) => l.id === id);
      if (!layer) return null;
      // Mid-scale: high enough to hear the instrument, low enough not to shriek.
      return {
        note: degreeToNote(p.scaleId, p.keyId, Math.floor(MELODY_ROWS / 2)),
        instrument: resolveInstrument(layer.instrument, layer.wave),
        volume: layer.volume ?? 1,
      };
    };
    // The LEVEL fader answers on RELEASE with one note at its new loudness —
    // "LEVEL" is unreadable at four; a note that is quieter is not.
    const onLaneVolumeDone = (value: number): void => {
      const v = editVoice();
      if (v) sound.previewNote(v.note, v.instrument, value);
    };
    // The ×2 lever answers by DOING it: one hit when it goes off, two when it
    // comes on. Nothing about "×2" is legible to a pre-reader, and until this
    // the switch changed nothing at all until some later tap on a note.
    const onTwiceMode = (armed: boolean): void => {
      const v = editVoice();
      if (!v) return;
      sound.previewNote(v.note, v.instrument, v.volume);
      if (armed) window.setTimeout(() => sound.previewNote(v.note, v.instrument, v.volume), 160);
    };

    // Generic record-button state machine (mic), reused by Voice + Keys. Holding
    // records until release. A tap — which is what a small child does, and which
    // used to answer "No mic?" — leaves the mic on until the next tap.
    const holdRecord = (
      setStatus: (status: string) => void,
      openingStatus: string,
      noMicStatus: string,
      onFinish: (bufferId: string) => void,
    ) => {
      let pressedAt = 0;
      let latchedAt = 0;
      const phase = micPhase;
      const finish = async (): Promise<void> => {
        phase.current = "stopping";
        setMicOpen(false);
        try { onFinish(await sound.stopRecording()); } catch (err) { console.warn("mic take was unusable", err); setStatus("Oops, I missed that! Try again."); }
        phase.current = "idle";
        setTaking(false);
      };
      const latch = (): void => {
        const take = micTake.current;
        phase.current = "latched";
        setTaking(true);
        latchedAt = performance.now();
        setStatus("Recording… tap again to stop!");
        window.setTimeout(() => {
          if (take === micTake.current && phase.current === "latched") void finish();
        }, TAP_TAKE_MS);
      };
      /** DONE during a take: end it now, whichever way it was started. */
      const stop = (): void => {
        if (phase.current === "latched" || phase.current === "recording") void finish();
      };
      const press = async (down: boolean): Promise<void> => {
        if (!down) {
          if (phase.current === "opening") phase.current = "tapped";
          else if (phase.current === "recording") {
            if (performance.now() - pressedAt < TAP_MS) latch();
            else void finish();
          }
          return;
        }
        if (phase.current === "latched" && performance.now() - latchedAt > TAP_SETTLE_MS) {
          void finish();
          return;
        }
        if (phase.current !== "idle") return;
        phase.current = "opening";
        const take = ++micTake.current;
        pressedAt = performance.now();
        // Stop the loop before opening the mic. On a laptop there is no headset:
        // whatever is playing goes out the speakers, straight back into the mic,
        // and then gets multiplied by the normalizer. Playback policy belongs
        // here rather than in the port — React already owns `engine` (see
        // `onStop` above), and the port stays free of opinions about transport.
        engine.stop();
        setMicOpen(true);
        setStatus(openingStatus);
        try {
          await sound.startRecording();
        } catch (err) {
          console.error("mic open failed", err);
          if (take !== micTake.current) return;
          phase.current = "idle";
          setMicOpen(false);
          setStatus(noMicStatus);
          return;
        }
        if (take !== micTake.current) return;
        const now = phase.current as HoldPhase;
        if (now === "tapped") latch();
        else if (now === "opening") {
          phase.current = "recording";
          setTaking(true);
        }
      };
      return { press, stop };
    };

    // My Voice ─────────────────────────────────────────────
    const voiceTake = holdRecord(
      setVoiceStatus,
      "Recording… let go to stop!",
      "No mic? No problem — try the Sound Pads!",
      (bufferId) => {
        const clip: Clip = { id: uniqueId("clip-voice"), source: { kind: "recording", bufferId }, effects: [], color: "#ff5d8f", label: nextRecordingLabel(getProject(), "My Voice") };
        dispatch({ type: "addClip", clip });
        setVoiceClipId(clip.id);
        sound.play(clip);
        setVoiceStatus("Tap an effect to turn it on — then PUT IN CAR!");
      },
    );
    // Each tap switches one effect ON or OFF and plays the take once, so the
    // kid hears exactly what that switch did (Eric, 2026-10-05). Two at most.
    const onVoiceFx = (effectId: EffectId): void => {
      const id = voiceClipRef.current;
      if (!id) return;
      const amount = effectId === "crazy" ? rng.next() : 0.6;
      dispatch({ type: "toggleEffect", clipId: id, effect: { id: effectId, amount } });
      const updated = getProject().clips[id];
      if (updated) sound.play(updated);
      const on = updated?.effects.length ?? 0;
      setVoiceStatus(
        on === 0 ? "Plain voice! Tap an effect to turn it on."
          : on < MAX_CLIP_EFFECTS ? "Add one more, or PUT IN CAR!"
            : "Two on! Tap one to turn it off.",
      );
    };
    const onVoicePlay = (): void => {
      const id = voiceClipRef.current;
      const clip = id ? getProject().clips[id] : undefined;
      if (clip) sound.play(clip);
    };
    // The voice was just put in the car: let the kid HEAR it there. Recording
    // stopped the loop (the mic would hear the speakers), and until this the
    // panel closed into silence — the new lane sat mute until someone found PLAY.
    const hearTheCar = (): void => {
      void engine.playLoop(getProject()).catch((err: unknown) => {
        console.warn("audio playback failed", err);
      });
    };
    // One way in: the take plays once at the top of every loop, as itself with
    // its effects on. (The former MAKE NOTES route made it a pitched melody,
    // which ignored the effects — the C4 card — and was the "different
    // treatment" Eric did not want. Voice Keys still makes notes.)
    const onVoiceSend = (): void => {
      const id = voiceClipRef.current;
      const p = getProject();
      const clip = id ? p.clips[id] : undefined;
      if (!id || !clip) return;
      if (!activeLayers(p).some((l) => l.id === id)) {
        const steps = new Array<boolean>(STEP_COUNT).fill(false);
        steps[0] = true;
        dispatch({ type: "addLayer", layer: makeLayer({ id, clipId: id, kind: "drum", station: "mic", steps }) });
      }
      // A full car refuses the lane. Keep the take and say why, rather than
      // closing on a recording that silently went nowhere.
      if (!activeLayers(getProject()).some((l) => l.id === id)) {
        setVoiceStatus("This car is full! Take a sound out, or make a new car.");
        setRefusal({ partId: activePart(getProject()).id });
        return;
      }
      setOpenTool(null);
      hearTheCar();
    };

    // Voice Keys ───────────────────────────────────────────
    const keysTake = holdRecord(
      setKeysStatus,
      "Singing… let go to stop! (try one long 'aaah')",
      "No mic? Try the Magic Pad!",
      (bufferId) => {
        const clip: Clip = { id: uniqueId("clip-keys"), source: { kind: "recording", bufferId }, effects: [], color: "#ffd166", label: nextRecordingLabel(getProject(), "Voice Keys") };
        dispatch({ type: "addClip", clip });
        setKeysClipId(clip.id);
        sound.previewNote("C4", voiceInstrumentId(bufferId));
        setKeysStatus("Tap the keys — then add it to the car!");
      },
    );
    const onKeysAudition = (row: number): void => {
      const id = keysClipRef.current;
      const c = id ? getProject().clips[id] : undefined;
      if (c?.source.kind !== "recording") return;
      const p = getProject();
      sound.previewNote(degreeToNote(p.scaleId, p.keyId, row), voiceInstrumentId(c.source.bufferId));
    };
    const onKeysSend = (): void => {
      const id = keysClipRef.current;
      const p = getProject();
      const c = id ? p.clips[id] : undefined;
      if (!id || c?.source.kind !== "recording") return;
      if (!activeLayers(p).some((l) => l.id === id)) {
        const notes: (number[] | null)[] = Array.from({ length: STEP_COUNT }, () => null);
        ([[0, 0], [4, 2], [8, 4], [12, 2]] as const).forEach(([i, row]) => { notes[i] = [row]; });
        dispatch({ type: "addLayer", layer: makeLayer({ id, clipId: id, kind: "melody", instrument: voiceInstrumentId(c.source.bufferId), station: "keys", notes }) });
      }
      if (!activeLayers(getProject()).some((l) => l.id === id)) {
        setKeysStatus("This car is full! Take a sound out, or make a new car.");
        setRefusal({ partId: activePart(getProject()).id });
        return;
      }
      setOpenTool(null);
      hearTheCar();
    };

    // Sound Pads ───────────────────────────────────────────
    // A pad tap HEARS the sound and PUTS IT IN THE CAR, as one looping lane
    // with a hit on the first step.
    //
    // It used to only make a noise: `sound.play` and nothing else, no command,
    // no state. That made Sound Pads the only one of the Workshop's instrument
    // characters whose panel could not put anything in the car — every other one
    // (Beat Maker, My Voice, Voice Keys, Magic Pad, and the three melody
    // characters) leaves a lane behind — so a kid who found a sound they liked
    // had no way to keep it, and nothing they tapped ever looped.
    //
    // Landing the lane is a COMPOUND action (the clip, then the lane) and goes
    // through `dispatchAll` so it is ONE undo step rather than two.
    const landSound = (clipId: string, clip: Clip, alreadyHasClip: boolean): void => {
      const existing = activeLayers(getProject());
      // Already on the board: the tap is an audition, not a second copy.
      if (existing.some((l) => l.clipId === clipId)) return;
      // Refuse rather than add a lane the chalkboard cannot show. The kid is
      // told why by the panel (`padsFull`), the same way the New Car picker says
      // "TRAIN YARD FULL" instead of silently doing nothing.
      if (existing.length >= VISIBLE_LANE_CAP) return;
      const cmds: Command[] = [];
      if (!alreadyHasClip) cmds.push({ type: "addClip", clip });
      cmds.push({
        type: "addLayer",
        layer: makeLayer({ id: clipId, clipId, kind: "drum", station: "pads", steps: firstStepOnly() }),
      });
      dispatchAll(cmds);
    };
    const onPadsPlay = (padId: string): void => {
      const p = getProject();
      if (padId.startsWith("builtin:")) {
        const assetId = padId.slice("builtin:".length);
        const s = getBuiltin(assetId);
        if (!s) return;
        const laneId = builtinLaneId(s);
        const clip: Clip = { id: laneId, source: { kind: "builtin", assetId }, effects: [], color: s.color, label: s.label };
        sound.play(clip);
        landSound(laneId, clip, !!p.clips[laneId]);
      } else if (padId.startsWith("clip:")) {
        const clipId = padId.slice("clip:".length);
        const clip = p.clips[clipId];
        if (!clip) return;
        sound.play(clip);
        // A recording is already a clip — only the lane is missing. Its lane id
        // IS the clip id, matching `onVoiceSend` / `onKeysSend` / `onMagicSend`.
        landSound(clipId, clip, true);
      }
    };

    // Magic Pad ────────────────────────────────────────────
    const onMagicPointer = (phase: "down" | "move" | "up", x: number, y: number): void => {
      if (phase === "down") { sound.thereminOn(); sound.setThereminXY(x, 1 - y); }
      else if (phase === "move") sound.setThereminXY(x, 1 - y);
      else sound.thereminOff();
    };
    const onMagicWave = (wave: ThereminWave): void => {
      setMagicWave(wave);
      sound.setThereminWaveform(wave);
    };
    let magicStartedAt = 0;
    const onMagicRecord = async (): Promise<void> => {
      const generation = magicGeneration.current;
      if (magicPhase.current === "idle") {
        magicPhase.current = "opening";
        try {
          await sound.startPerformanceRecording();
          if (generation !== magicGeneration.current) return;
          magicPhase.current = "recording";
          magicStartedAt = performance.now();
          setMagicRecording(true);
          setTaking(true);
          setMagicStatus("Recording… drag to play, then Stop!");
        } catch {
          if (generation !== magicGeneration.current) return;
          magicPhase.current = "idle";
          setMagicStatus("Couldn’t start recording. Try again!");
        }
        return;
      }
      if (magicPhase.current !== "recording" || performance.now() - magicStartedAt < TAP_SETTLE_MS) return;
      magicPhase.current = "stopping";
      setMagicRecording(false);
      sound.thereminOff();
      try {
        const bufferId = await sound.stopPerformanceRecording();
        if (generation !== magicGeneration.current) {
          sound.discardRecording?.(bufferId);
          return;
        }
        const clip: Clip = { id: uniqueId("clip-magic"), source: { kind: "recording", bufferId }, effects: [], color: "#8338ec", label: nextRecordingLabel(getProject(), "Magic Pad") };
        dispatch({ type: "addClip", clip });
        setMagicClipId(clip.id);
        sound.play(clip);
        setMagicStatus("Nice! Send it to the car, or play more.");
      } catch {
        if (generation === magicGeneration.current) setMagicStatus("Nothing captured — try again!");
      } finally {
        if (generation === magicGeneration.current) {
          magicPhase.current = "idle";
          setTaking(false);
        }
      }
    };
    const onMagicSend = (): void => {
      const id = magicClipRef.current;
      const p = getProject();
      if (!id || !p.clips[id]) return;
      if (!activeLayers(p).some((l) => l.id === id)) {
        const steps = new Array<boolean>(STEP_COUNT).fill(false);
        steps[0] = true;
        dispatch({ type: "addLayer", layer: makeLayer({ id, clipId: id, kind: "drum", station: "magic", steps }) });
      }
      // Same rule as My Voice and Voice Keys: a full car refuses the lane, so
      // keep the take and say why instead of closing on a recording that went
      // nowhere (roadmap "Full-car feedback", the Magic Pad was the one left).
      if (!activeLayers(getProject()).some((l) => l.id === id)) {
        setMagicStatus("This car is full! Take a sound out, or make a new car.");
        setRefusal({ partId: activePart(getProject()).id });
        return;
      }
      setOpenTool(null);
      hearTheCar();
    };

    const subs = [
      ["workshop-cell-toggled", onCell], ["workshop-instrument-added", onInstrument],
      ["workshop-car-color-picked", onCarColor],
      ["workshop-layer-selected", onSelect],
      ["transport-play", onPlay], ["transport-stop", onStop], ["transport-toggle", onTogglePlay], ["tempo-changed", onTempo],
      ["workshop-loop-car", onLoopCar],
      ["tool-closed", onToolClosed],
      ["workshop-open-tool", onOpenTool],
      ["nav-map", onNavMap], ["nav-yard", onNavYard],
      ["workshop-send-to-yard", onSendToYard], ["workshop-car-departed", onCarDeparted],
      ["workshop-new-car", onNewCar], ["workshop-surprise", onSurprise],
      ["workshop-open-car", onOpenCar],
      ["workshop-layer-muted", onLayerMuted],
      ["workshop-layer-delete", onLayerDelete], ["workshop-edit-melody", onEditMelody],
      ["workshop-add-melody", onAddMelody],
      ["tool-melody-toggle", onMelodyToggle], ["tool-melody-double", onMelodyDouble],
      ["tool-melody-twice-mode", onTwiceMode],
      ["tool-lane-wobble", onLaneWobble], ["tool-lane-crunch", onLaneCrunch],
      ["tool-lane-volume", onLaneVolume], ["tool-lane-volume-done", onLaneVolumeDone],
      ["tool-voice-record", voiceTake.press], ["tool-voice-stop", voiceTake.stop], ["tool-voice-fx", onVoiceFx], ["tool-voice-play", onVoicePlay], ["tool-voice-send", onVoiceSend],
      ["tool-keys-record", keysTake.press], ["tool-keys-stop", keysTake.stop], ["tool-keys-audition", onKeysAudition], ["tool-keys-send", onKeysSend],
      ["tool-pads-play", onPadsPlay],
      ["tool-magic-pointer", onMagicPointer], ["tool-magic-wave", onMagicWave],
      ["tool-magic-record", onMagicRecord], ["tool-magic-send", onMagicSend],
    ] as const;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    subs.forEach(([ev, fn]) => EventBus.on(ev as never, fn as any));
    return () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      subs.forEach(([ev, fn]) => EventBus.off(ev as never, fn as any));
    };
  }, [dispatch, dispatchAll, engine, sound, rng, getProject, surprise]);

  // Phaser owns nav, tools, transport and the grid. The notice floats above it.
  return (
    <div style={VIEW_OVERLAY}>
      <PhaserScene scene={WorkshopScene} onSceneReady={handleSceneReady} />
      {showCarFull && (
        <SceneNotice>This car is full! Remove a track or start a new car.</SceneNotice>
      )}
    </div>
  );
};
