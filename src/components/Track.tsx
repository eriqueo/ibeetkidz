import { FC, useCallback, useEffect, useMemo, useRef } from "react";
import { useApp, useProject } from "../app/context.tsx";
import { AppView } from "../core/types.ts";
import { liveTrain } from "../core/project-state.ts";
import { PhaserScene, VIEW_OVERLAY } from "./PhaserScene.tsx";
import { EventBus } from "../game/EventBus.ts";
import { TrackScene, type TrackCar } from "../game/scenes/TrackScene.ts";
import { TrackV3Scene } from "../game/scenes/TrackV3Scene.ts";
import { carCargo, carIdentities, carLiveries } from "../core/car-identity.ts";
import { degreeToNote } from "../core/scale.ts";
import { isTerrainKind } from "../core/terrain.ts";
import { laneGroup } from "../core/lane-color.ts";
import { riderSprite } from "../game/instrument-station.ts";
import { TrackModeIntentCoordinator } from "../game/track-mode-intent.ts";
import { jamSound } from "../game/rider-jam.ts";
import {
  TRACK_TOOLBAR_IDS,
  type TrackToolbarId,
} from "../game/scene-layout.ts";
import {
  LATCH_UNIT_BARS,
  TERRAIN_KINDS,
  isModeKind,
  type TerrainKind,
  type TerrainRide,
} from "../core/terrain.ts";

const SONG_FILE_NAME = "my-train-song.wav";
const TRACK_CHROME_STORAGE_KEY = "ibeetkidz.track.chrome";

interface TrackToolbarPreferences {
  readonly version: 2;
  readonly headerVisible: boolean;
  readonly jobsVisible: boolean;
}

const DEFAULT_TRACK_TOOLBARS: TrackToolbarPreferences = {
  version: 2,
  headerVisible: true,
  jobsVisible: true,
};

function readTrackToolbarPreferences(): TrackToolbarPreferences {
  if (typeof window === "undefined") return DEFAULT_TRACK_TOOLBARS;
  try {
    const stored = window.localStorage.getItem(TRACK_CHROME_STORAGE_KEY);
    // Expand side of the preference migration: old focus mode controlled both
    // decks, so preserve that choice until the kid changes either new key.
    if (stored === "hidden" || stored === "visible") {
      const visible = stored === "visible";
      return { version: 2, headerVisible: visible, jobsVisible: visible };
    }
    if (stored === null) return DEFAULT_TRACK_TOOLBARS;
    const parsed: unknown = JSON.parse(stored);
    if (
      typeof parsed === "object"
      && parsed !== null
      && (parsed as { version?: unknown }).version === 2
      && typeof (parsed as { headerVisible?: unknown }).headerVisible === "boolean"
      && typeof (parsed as { jobsVisible?: unknown }).jobsVisible === "boolean"
    ) {
      return parsed as TrackToolbarPreferences;
    }
    return DEFAULT_TRACK_TOOLBARS;
  } catch {
    return DEFAULT_TRACK_TOOLBARS;
  }
}

function writeTrackToolbarPreferences(preferences: TrackToolbarPreferences): void {
  try {
    window.localStorage.setItem(TRACK_CHROME_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Storage can be unavailable in private/restricted contexts. The controls
    // still work for this visit; persistence is a convenience, not a gate.
  }
}

/**
 * The side-scroller is the Track. `?oval` opts back into the old ring.
 *
 * This was the other way round from 2026-08-07 to 2026-08-16, with the comment
 * "the oval stays the default until v3 is demonstrably better". It is better,
 * and by then the comment was the only thing still saying otherwise: the
 * side-scroller had picked up parallax art, side-on rolling stock, wheelsets
 * and contact shadows, hill/bridge/rain terrain that changes how the song
 * SOUNDS, the terrain legend, latching night/tunnel/tiny/giant modes, the
 * BACKWARDS lever, weather, the crew riding inside the cars and the Beat
 * Lantern — roughly AR-034 through AR-059 — none of which a kid could reach
 * without typing a query string.
 *
 * The reason it is better is structural, not cosmetic: terrain is a SEQUENCE,
 * and a ring cannot show sequence. On the oval half the cars always travel the
 * opposite way across the screen and "next" has no direction. Unrolled, the
 * ground under bar b, the car for bar b and the terrain applied to bar b travel
 * together and reach a fixed playhead at the same instant.
 *
 * `?oval` stays because the ring is still a working scene with tests of its
 * own, and because a flip this size should be reversible from the URL bar
 * before it is reversible from a deploy. Both are driven by the same transport
 * and the same EventBus actions.
 */
function wantsOval(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).has("oval");
}

export const Track: FC = () => {
  const { dispatch, dispatchAll, engine, sound } = useApp();
  const project = useProject();
  const oval = useMemo(wantsOval, []);
  const sceneRef = useRef<TrackScene | null>(null);
  const v3Ref = useRef<TrackV3Scene | null>(null);

  // Same derived identity the Yard shows, so a car a kid picked out in the
  // sidings is recognisably the same car riding the oval.
  const liveries = useMemo(() => carLiveries(project.parts), [project.parts]);

  const cars = useMemo<TrackCar[]>(() => {
    const byId = new Map(project.parts.map((p) => [p.id, p]));
    return liveTrain(project).map((c) => {
      const part = byId.get(c.partId)!;
      return {
        id: c.instanceId,
        livery: liveries.get(part.id) ?? 0,
        cargo: carCargo(part, project.clips),
        carType: part.carType,
        muted: c.muted,
      };
    });
  }, [project, liveries]);

  const carsRef = useRef(cars);
  carsRef.current = cars;

  // The side-scroller takes the SAME identity the Workshop LCD and the Yard
  // sidings show — one producer, so "car 3" is car 3 everywhere.
  const v3Cars = useMemo(() => {
    const ids = carIdentities(project.parts, project.clips);
    const byId = new Map(project.parts.map((p) => [p.id, p]));
    return liveTrain(project).map((c) => {
      const id = ids.get(c.partId);
      // The crew riding this car — `riderSprite` is the one collapse rule,
      // shared with the Workshop (fox and chipmunk ride for their own
      // percussion lanes; every other drum lane rides the frog).
      const crew: string[] = [];
      for (const layer of byId.get(c.partId)?.layers ?? []) {
        const key = riderSprite(layer.station, layer.kind, laneGroup(layer.kind, project.clips[layer.clipId]));
        if (!crew.includes(key)) crew.push(key);
      }
      return {
        id: c.instanceId,
        number: id?.number ?? 1,
        livery: id?.liveryIndex ?? 0,
        carType: id?.carType ?? "boxcar",
        muted: c.muted,
        // Everyone who plays on this car rides it. A cap of three used to hide
        // the rest; the scene now shares the roof out by head count instead.
        crew,
      };
    });
  }, [project]);
  const v3CarsRef = useRef(v3Cars);
  v3CarsRef.current = v3Cars;

  // Latest project for the EventBus listeners (registered once, no stale closure).
  const projectRef = useRef(project);
  projectRef.current = project;

  // Each latched GEOMETRY mode's current visual unit span (hill/bridge/rain —
  // the modes with world geometry; night/tunnel/tiny/giant are shades and
  // scale, not spans). Audio holds by itself (the latch's revert sits far
  // out); these are only which mound/deck/squall is drawn, advanced unit by
  // unit in the tick below while latched. A toggled-off kind keeps a CLOSED
  // span here briefly so its tail scrolls away; the tick prunes it.
  const latchedRidesRef = useRef(new Map<TerrainKind, TerrainRide>());

  // View preferences and performance gestures are refs because EventBus
  // listeners are registered once and neither drives a React render.
  const toolbarPreferencesRef = useRef(readTrackToolbarPreferences());
  const modeIntentsRef = useRef<TrackModeIntentCoordinator | null>(null);

  // One visual projection of AudioEngine's latched ride modes. Manual STOP is
  // the terminal edge; Ride itself is intentionally endless.
  const pushModesToScene = useCallback(() => {
    const v3 = v3Ref.current;
    if (!v3) return;
    const modes = engine.latchedModes;
    v3.setTerrainRides([...latchedRidesRef.current.values()]);
    v3.setModeLatched(new Set(modes));
    v3.setNightTunnel(modes.has("night"), modes.has("tunnel"));
    v3.setTrainScale((modes.has("tiny") ? 0.6 : 1) * (modes.has("giant") ? 1.4 : 1));
  }, [engine]);

  const reconcileStoppedRideVisuals = useCallback(() => {
    modeIntentsRef.current?.clear();
    latchedRidesRef.current.clear();
    pushModesToScene();
    // TUNNEL's ordinary exit is distance-driven. At a terminal stop there is
    // no remaining travel to complete it, so settle that transition now.
    v3Ref.current?.settleTunnelAtStop();
  }, [pushModesToScene]);

  const handleSceneReady = useCallback((scene: import("phaser").Scene) => {
    // A song still being made can outlast the screen; it must not reach a closed scene.
    scene.events.once("shutdown", () => {
      v3Ref.current = null;
      sceneRef.current = null;
    });
    if (scene instanceof TrackV3Scene) {
      v3Ref.current = scene;
      scene.setCars(v3CarsRef.current);
      scene.setTempo(projectRef.current.tempoBpm);
      scene.setBackwards(engine.isReversed);
      pushModesToScene();
      for (const toolbar of TRACK_TOOLBAR_IDS) {
        const key = `${toolbar}Visible` as const;
        scene.setToolbarVisible(toolbar, toolbarPreferencesRef.current[key]);
      }
      return;
    }
    sceneRef.current = scene as TrackScene;
    sceneRef.current.setCars(carsRef.current);
    sceneRef.current.setTempo(projectRef.current.tempoBpm);
  }, [engine, pushModesToScene]);

  useEffect(() => {
    sceneRef.current?.setCars(cars);
    v3Ref.current?.setCars(v3CarsRef.current);
  }, [cars, v3Cars]);

  // Build the ride's voices while the kid is still looking at the train, so
  // the Ride press does not freeze on them. A failed rehearsal costs nothing:
  // the Ride builds whatever is missing, as it always did.
  useEffect(() => {
    engine.rehearse(projectRef.current).catch(() => undefined);
  }, [engine]);
  useEffect(() => {
    sceneRef.current?.setTempo(project.tempoBpm);
    v3Ref.current?.setTempo(project.tempoBpm);
  }, [project.tempoBpm]);

  // Phaser transport buttons → audio engine / state, across the EventBus.
  useEffect(() => {
    const setTempo = (b: number) => {
      const bpm = Math.max(40, Math.min(220, b));
      dispatch({ type: "setTempo", bpm });
      engine.setTempo(bpm);
    };
    // Commit one mode only after a Ride is authoritative. AudioEngine remains
    // strict: it owns the transport timestamp and may still refuse with null.
    const commitMode = (kind: Parameters<typeof engine.toggleMode>[0]) => {
      const { on, atBar } = engine.toggleMode(kind, projectRef.current);
      if (atBar === null) return;
      if ((TERRAIN_KINDS as readonly string[]).includes(kind)) {
        const geo = kind as TerrainKind;
        const rides = latchedRidesRef.current;
        if (on) {
          rides.set(geo, { kind: geo, startBar: atBar, endBar: atBar + LATCH_UNIT_BARS });
        } else {
          const open = rides.get(geo);
          if (open) rides.set(geo, { ...open, endBar: Math.min(open.endBar, atBar) });
        }
      }
      pushModesToScene();
    };

    const modeIntents = new TrackModeIntentCoordinator({
      isRideActive: () => engine.isPlaying && engine.playMode === "ride",
      hasTrain: () => liveTrain(projectRef.current).length > 0,
      // UNDO can take the last car off while the Track is open. MAP leads to the Yard.
      onNoTrain: () => EventBus.emit("point-at", "track-control:btn-nav-map"),
      startRide: () => engine.playRide(projectRef.current),
      commitMode,
      setPendingModes: (kinds) => v3Ref.current?.setModePending(kinds),
      onStartFailed: (err) => console.warn("audio playback failed", err),
    });
    modeIntentsRef.current = modeIntents;

    const onPlay = () => {
      modeIntents.startRide();
    };
    const onStop = () => {
      engine.stop(); // also drops every mode latch — flat ground on stop
      reconcileStoppedRideVisuals();
    };
    const onTogglePlay = () => {
      if (engine.isPlaying) onStop();
      else onPlay();
    };
    const onTempo = (delta: number) => setTempo(projectRef.current.tempoBpm + delta);
    // The side-scroller's slider sends where it was let go, not a step.
    const onTempoSet = (bpm: number) => setTempo(bpm);
    const onNav = (view: AppView) => dispatch({ type: "setActiveView", view });
    // Tap a car on the oval → toggle its tarp (mute). The tarp visual follows
    // from the state change (setCars rebuild).
    const onMuteToggle = (instanceId: string) => {
      const slot = liveTrain(projectRef.current).find((c) => c.instanceId === instanceId);
      if (slot) dispatch({ type: "muteCar", instanceId, muted: !slot.muted });
    };
    // Tap a car on the side-scroller → edit THAT car in the Workshop. The ride
    // keeps playing (nothing here stops the transport), so a kid can fix a
    // lane and hear the change on the song's next pass — edit on the fly.
    const onCarEdit = (instanceId: string) => {
      const slot = liveTrain(projectRef.current).find((c) => c.instanceId === instanceId);
      if (!slot) return;
      dispatch({ type: "selectCar", partId: slot.partId });
      dispatch({ type: "setActiveView", view: "workshop" });
    };
    // Tap the engine → "toot-toot", as a chord from the song's own scale so it
    // fits in with whatever the train is playing.
    const onWhistle = () => {
      const { scaleId, keyId } = projectRef.current;
      const toot = () => {
        for (const row of [0, 2, 4]) sound.previewNote(degreeToNote(scaleId, keyId, row), "organ", 0.5);
      };
      toot();
      window.setTimeout(toot, 260);
    };
    // Tap a rider → they play along, on top of whatever the train is playing.
    const onRider = (instanceId: string, riderKey: string, tap: number) => {
      const jam = jamSound(projectRef.current, instanceId, riderKey, tap);
      if (jam?.kind === "clip") sound.play(jam.clip, jam.volume);
      else if (jam) sound.previewNote(jam.note, jam.instrument, jam.volume);
    };
    // CLEAR → empty the whole train as ONE undo step, with the "put it back"
    // chip (removing the kid's whole build is exactly what the chip is for).
    // The ride stops too: with no train there is nothing to ride.
    const onClearTrain = () => {
      const cmds = liveTrain(projectRef.current).map(
        (c) => ({ type: "removeFromTrain", instanceId: c.instanceId }) as const,
      );
      if (cmds.length === 0) return;
      engine.stop();
      reconcileStoppedRideVisuals();
      dispatchAll(cmds, "The whole train");
    };
    // A ride mode toggled: LATCHED, STACKING — every mode is independent, tap
    // on, tap off, pile them up (Eric, 2026-08-13). The bar a change lands on
    // is resolved from the TRANSPORT inside the adapter — never from where
    // the train happens to be drawn (charter A4).
    const onMode = (kind: string) => {
      if (!isModeKind(kind) || !v3Ref.current) return;
      modeIntents.request(kind);
    };
    // Terrain events from chrome that predates modes: the oval's momentary
    // flash. The v3 job bar emits `track-mode-toggled` instead.
    const onTerrain = (kind: string) => {
      if (!isTerrainKind(kind)) return;
      if (v3Ref.current) {
        onMode(kind);
        return;
      }
      if (engine.applyTerrain(kind, projectRef.current)) {
        sceneRef.current?.showTerrain?.(kind);
      }
    };
    // BACKWARDS: everything sampled plays tape-reversed until toggled again.
    const onBackwards = () => {
      void engine.toggleReversed(projectRef.current).then((on) => {
        v3Ref.current?.setBackwards(on);
      }).catch((err: unknown) => {
        console.warn("audio reconcile failed", err);
      });
    };
    const onToolbarToggled = (toolbar: TrackToolbarId) => {
      const visibilityKey = `${toolbar}Visible` as const;
      const preferences = toolbarPreferencesRef.current;
      const visible = !preferences[visibilityKey];
      const next = { ...preferences, [visibilityKey]: visible };
      toolbarPreferencesRef.current = next;
      writeTrackToolbarPreferences(next);
      v3Ref.current?.setToolbarVisible(toolbar, visible);
    };
    EventBus.on("transport-play", onPlay);
    EventBus.on("transport-stop", onStop);
    EventBus.on("transport-toggle", onTogglePlay);
    EventBus.on("tempo-changed", onTempo);
    EventBus.on("tempo-set", onTempoSet);
    EventBus.on("track-nav", onNav);
    EventBus.on("track-car-mute-toggled", onMuteToggle);
    EventBus.on("track-car-edit", onCarEdit);
    EventBus.on("track-whistle", onWhistle);
    EventBus.on("track-rider-tapped", onRider);
    EventBus.on("track-clear-train", onClearTrain);
    EventBus.on("terrain-picked", onTerrain);
    EventBus.on("track-mode-toggled", onMode);
    EventBus.on("track-backwards-toggled", onBackwards);
    EventBus.on("track-toolbar-toggled", onToolbarToggled);
    return () => {
      modeIntents.dispose();
      if (modeIntentsRef.current === modeIntents) modeIntentsRef.current = null;
      EventBus.off("transport-play", onPlay);
      EventBus.off("transport-stop", onStop);
      EventBus.off("transport-toggle", onTogglePlay);
      EventBus.off("tempo-changed", onTempo);
      EventBus.off("tempo-set", onTempoSet);
      EventBus.off("track-nav", onNav);
      EventBus.off("track-car-mute-toggled", onMuteToggle);
      EventBus.off("track-car-edit", onCarEdit);
      EventBus.off("track-whistle", onWhistle);
      EventBus.off("track-rider-tapped", onRider);
      EventBus.off("track-clear-train", onClearTrain);
      EventBus.off("terrain-picked", onTerrain);
      EventBus.off("track-mode-toggled", onMode);
      EventBus.off("track-backwards-toggled", onBackwards);
      EventBus.off("track-toolbar-toggled", onToolbarToggled);
    };
  }, [dispatch, dispatchAll, engine, pushModesToScene, reconcileStoppedRideVisuals, sound]);

  // SEND flow: the scene owns the plaque + result panel (in-scene, charter-
  // styled); this side owns the audio render and the share/download side
  // effects, pushing each outcome back into the scene so the kid always gets
  // an explicit "Sent!"/"Saved!" — a bare download is invisible on iOS.
  useEffect(() => {
    let rendering = false;
    let file: File | null = null;
    let active = true;
    // Whichever Track is mounted gets the SEND state. Both scenes take the
    // same `SendUiState` and both mount the same `SendSongPanel`, so this is
    // one flow with two hosts rather than two flows.
    const setUi = (s: Parameters<TrackScene["setSendState"]>[0]): void => {
      if (!active) return;
      sceneRef.current?.setSendState(s);
      v3Ref.current?.setSendState(s);
    };

    const onSend = async (): Promise<void> => {
      if (rendering) return;
      rendering = true;
      setUi({ kind: "recording" });
      try {
        const blob = await engine.renderSong(projectRef.current);
        file = new File([blob], SONG_FILE_NAME, { type: "audio/wav" });
        const canShare =
          typeof navigator.share === "function" &&
          navigator.canShare?.({ files: [file] }) === true;
        setUi({ kind: "ready", canShare });
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") {
          setUi({ kind: "idle" });
        } else {
          console.error("send-song render failed", err);
          setUi({ kind: "error" });
        }
      } finally {
        rendering = false;
        reconcileStoppedRideVisuals();
      }
    };
    // Called synchronously from the canvas tap (EventBus emits are sync), so
    // the OS share sheet still sees the user gesture.
    const onShare = (): void => {
      if (!file) return;
      navigator
        .share({ files: [file], title: "My train song" })
        .then(() => setUi({ kind: "shared" }))
        .catch(() => {
          // The kid closed the share sheet — not an error, stay on the panel.
        });
    };
    const onSave = (): void => {
      if (!file) return;
      const url = URL.createObjectURL(file);
      const a = document.createElement("a");
      a.href = url;
      a.download = SONG_FILE_NAME;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setUi({ kind: "saved" });
    };
    const onClose = (): void => setUi({ kind: "idle" });

    const onSendVoid = (): void => void onSend();
    EventBus.on("track-send", onSendVoid);
    EventBus.on("track-send-share", onShare);
    EventBus.on("track-send-save", onSave);
    EventBus.on("track-send-close", onClose);
    return () => {
      active = false;
      if (rendering) engine.stop();
      EventBus.off("track-send", onSendVoid);
      EventBus.off("track-send-share", onShare);
      EventBus.off("track-send-save", onSave);
      EventBus.off("track-send-close", onClose);
    };
  }, [engine, reconcileStoppedRideVisuals]);

  useEffect(() => {
    let raf = 0;
    const tick = (frameMs: number) => {
      const v3scene = v3Ref.current;
      if (v3scene) {
        const riding = engine.isPlaying && engine.playMode === "ride";
        v3scene.setMoving(riding);
        if (riding) {
          // ABSOLUTE bars, not a normalized lap: the side-scroller lays the
          // world out in bar order and never wraps its own position, so a
          // terrain scheduled at bar 37 is drawn at bar 37. ONE read, off the
          // smoothed clock: the raw audio clock stands still for most frames.
          const pos = Math.max(0, engine.getTransportBars(frameMs));
          const bar = Math.floor(pos);
          v3scene.setSongPosition(pos);
          // Each LATCHED geometry mode re-arms its visual unit as the train
          // crosses its span boundary: mound after mound is a mountain range,
          // deck after deck a viaduct. The profile returns to ground at every
          // unit edge, so the handoff between units is seamless. Closed spans
          // (toggled off) are pruned once they have scrolled well past.
          const rides = latchedRidesRef.current;
          let changed = false;
          for (const [geo, open] of rides) {
            if (engine.latchedModes.has(geo)) {
              if (bar >= open.endBar) {
                rides.set(geo, {
                  kind: geo,
                  startBar: open.endBar,
                  endBar: open.endBar + LATCH_UNIT_BARS,
                });
                changed = true;
              }
            } else if (bar > open.endBar + 4) {
              rides.delete(geo);
              changed = true;
            }
          }
          if (changed) v3scene.setTerrainRides([...rides.values()]);
        }
      }
      const scene = sceneRef.current;
      if (scene) {
        const riding = engine.isPlaying && engine.playMode === "ride";
        scene.setMoving(riding);
        if (riding) {
          // One continuous read off the smoothed clock. Stepped reads made the
          // jerky train twice: 16 hops per bar, then the audio clock's own
          // buffer-sized jumps.
          const totalBars = carsRef.current.length;
          if (totalBars > 0) {
            const pos = Math.max(0, engine.getTransportBars(frameMs));
            scene.setProgress((pos % totalBars) / totalBars);
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [engine, reconcileStoppedRideVisuals, sound]);

  return (
    <div style={VIEW_OVERLAY}>
      <PhaserScene
        scene={oval ? TrackScene : TrackV3Scene}
        onSceneReady={handleSceneReady}
      />

      {/* The whole view lives inside TrackScene now: nav + transport are Tiled
          chrome, muting is tap-the-car-to-tarp-it, and the SEND flow (plaque +
          result panel) is in-scene too — all over the EventBus. (The old HTML
          tarp strip drifted into the letterbox on non-16:9 screens — HTML
          overlays can't track the FIT-scaled canvas.) */}
    </div>
  );
};
