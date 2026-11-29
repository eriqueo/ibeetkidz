import { FC, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApp, useProject } from "../app/context.tsx";
import { PhaserScene, VIEW_OVERLAY } from "./PhaserScene.tsx";
import { YardScene, type YardCar, type YardTrainCar } from "../game/scenes/YardScene.ts";
import { liveTrain } from "../core/project-state.ts";
import { carCargo, carLiveries } from "../core/car-identity.ts";
import { laneGroup } from "../core/lane-color.ts";
import { riderSprite } from "../game/instrument-station.ts";
import { AppView } from "../core/types.ts";
import { EventBus } from "../game/EventBus.ts";

let instSeq = 0;
const newInstanceId = (): string => `inst-${Date.now().toString(36)}-${instSeq++}`;

export const Yard: FC = () => {
  const { dispatch, dispatchAll, engine } = useApp();
  const project = useProject();
  const sceneRef = useRef<YardScene | null>(null);
  const selectedTrainRef = useRef<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Identity is DERIVED, never stored: which livery a car wears comes from its
  // position in the colour table, and what it carries is folded out of its own
  // lanes on every render. Nothing to migrate, and a car that gains a drum lane
  // is visibly carrying drums the moment the kid comes back to the Yard.
  const liveries = useMemo(() => carLiveries(project.parts), [project.parts]);

  const crewByPart = useMemo(() => {
    const out = new Map<string, readonly string[]>();
    for (const part of project.parts) {
      const crew: string[] = [];
      for (const layer of part.layers) {
        const key = riderSprite(layer.station, layer.kind, laneGroup(layer.kind, project.clips[layer.clipId]));
        if (!crew.includes(key)) crew.push(key);
      }
      out.set(part.id, crew);
    }
    return out;
  }, [project.parts, project.clips]);

  const cars = useMemo<YardCar[]>(
    () =>
      project.parts.map((p) => ({
        id: p.id,
        livery: liveries.get(p.id) ?? 0,
        cargo: carCargo(p, project.clips),
        crew: crewByPart.get(p.id) ?? [],
        name: p.name,
        carType: p.carType,
      })),
    [project.parts, project.clips, liveries, crewByPart],
  );

  const train = useMemo<YardTrainCar[]>(() => {
    const byId = new Map(project.parts.map((p) => [p.id, p]));
    return liveTrain(project).map((c) => {
      const part = byId.get(c.partId)!;
      return {
        instanceId: c.instanceId,
        partId: c.partId,
        livery: liveries.get(part.id) ?? 0,
        cargo: carCargo(part, project.clips),
        crew: crewByPart.get(part.id) ?? [],
        name: part.name,
        carType: part.carType,
        muted: c.muted,
      };
    });
  }, [project, liveries, crewByPart]);

  const carsRef = useRef(cars); carsRef.current = cars;
  const trainRef = useRef(train); trainRef.current = train;
  const projectRef = useRef(project); projectRef.current = project;

  const handleSceneReady = useCallback((scene: import("phaser").Scene) => {
    sceneRef.current = scene as YardScene;
    selectedTrainRef.current = null;
    sceneRef.current.setCars(
      carsRef.current,
      trainRef.current,
      projectRef.current.activePartId,
    );
  }, []);

  useEffect(() => {
    sceneRef.current?.setCars(cars, train, project.activePartId);
  }, [cars, train, project.activePartId]);

  // The Yard is quiet until a car is tapped. A Workshop loop used to follow the
  // kid in here, where nothing can stop it. Eric also heard that carried-over
  // loop skip in the Yard (2026-09-21); its `?perf` report showed no late
  // audio and clean frames, so the cause is NOT known — this removes the
  // situation, it does not explain it.
  useEffect(() => {
    engine.stop();
  }, [engine]);

  // Phaser (YardScene) + the data-driven Tiled hits → state, across the EventBus.
  // The crane/departure ANIMATIONS live in YardScene: the panel "couple"/"send"
  // hits emit `yard-add`/`yard-depart` intents (handled in the scene), whose tween
  // onComplete emits `yard-add-to-train`/`yard-send-to-track` — so the dispatch
  // here follows the animation. Selection-aware actions (edit/delete) target the
  // ACTIVE car, which a palette tap (`yard-car-selected`) makes current.
  useEffect(() => {
    // Tapping a car in the palette also PLAYS it. Identity by sight answers
    // "where is the one I want?"; hearing it answers "is this the one?" — the
    // confirmation gesture. ONCE through, then silence: the Yard has no STOP,
    // so a loop started here (or carried in from the Workshop) had no way to
    // end. It no-ops until the boot gesture has started the AudioContext.
    const playOnce = (partId: string) => {
      void engine.playCarOnce(partId, projectRef.current).catch((err: unknown) => {
        console.warn("audio playback failed", err);
      });
    };
    const say = (text: string) => {
      setToast(text);
      window.setTimeout(() => setToast(null), 2200);
    };
    // A tap selects the car and plays it once, so the kid hears which one
    // the bar below will act on.
    const onSelect = (partId: string) => {
      dispatch({ type: "setActivePart", partId });
      playOnce(partId);
    };
    const onAdd = (partId: string) =>
      dispatch({ type: "addToTrain", instanceId: newInstanceId(), partId });
    const onSend = () => dispatch({ type: "setActiveView", view: "track" });
    // A car on the train is picked the same way as one on a siding: it becomes
    // the active car (so EDIT means it) and plays once. What it adds is the
    // SLOT — the thing REMOVE acts on.
    const onTrainSelect = (instanceId: string | null) => {
      selectedTrainRef.current = instanceId;
      const slot = liveTrain(projectRef.current).find((car) => car.instanceId === instanceId);
      if (!slot) return;
      dispatch({ type: "setActivePart", partId: slot.partId });
      playOnce(slot.partId);
    };
    // REMOVE takes the tapped train car out, wherever it sits.
    const onRemoveFromTrain = () => {
      const target = liveTrain(projectRef.current)
        .find((car) => car.instanceId === selectedTrainRef.current);
      if (!target) {
        say("Tap a car on the train first.");
        return;
      }
      selectedTrainRef.current = null;
      dispatch({ type: "removeFromTrain", instanceId: target.instanceId });
    };
    // UNHITCH uncouples the car at the end of the train, as a real one would.
    const onUnhitch = () => {
      const last = liveTrain(projectRef.current).at(-1);
      if (last) dispatch({ type: "removeFromTrain", instanceId: last.instanceId });
    };
    // CLEAR empties the whole train as ONE undo step, with the "put it back"
    // chip: taking apart the kid's whole build is exactly what the chip is
    // for. (The Track did this until its header lost the key, 2026-10-05.)
    const onClearTrain = () => {
      const cmds = liveTrain(projectRef.current).map(
        (c) => ({ type: "removeFromTrain", instanceId: c.instanceId }) as const,
      );
      if (cmds.length === 0) {
        say("The train is already empty.");
        return;
      }
      selectedTrainRef.current = null;
      dispatchAll(cmds, "The whole train");
    };
    // A car was dragged to a new place on the assembly line. The scene sends
    // the whole new order and the reducer takes the whole new order, so there
    // is nothing here to translate — which is why `reorderTrain` needed no
    // change to gain its first caller.
    const onReorder = (instanceIds: readonly string[]) =>
      dispatch({ type: "reorderTrain", instanceIds });
    const onEditCar = () => dispatch({ type: "setActiveView", view: "workshop" });
    // The TRACK plaque is the ONE way to the Track from here. It needs an
    // assembled train (same guard as the Map's hit), and it sends that train
    // off down the line first: the scene answers `yard-depart` with the
    // departure, then `yard-send-to-track`. The action bar used to carry a
    // second TO TRACK button doing the same thing.
    const onNav = (view: AppView) => {
      if (view !== "track") {
        dispatch({ type: "setActiveView", view });
        return;
      }
      if (liveTrain(projectRef.current).length === 0) {
        say("Build a train first! HITCH some cars.");
        return;
      }
      EventBus.emit("yard-depart");
    };
    EventBus.on("yard-car-selected", onSelect);
    EventBus.on("yard-train-selected", onTrainSelect);
    EventBus.on("yard-add-to-train", onAdd);
    EventBus.on("yard-send-to-track", onSend);
    EventBus.on("yard-remove-from-train", onRemoveFromTrain);
    EventBus.on("yard-reorder-train", onReorder);
    EventBus.on("yard-unhitch", onUnhitch);
    EventBus.on("yard-clear-train", onClearTrain);
    EventBus.on("yard-edit-car", onEditCar);
    EventBus.on("yard-nav", onNav);
    return () => {
      EventBus.off("yard-unhitch", onUnhitch);
      EventBus.off("yard-clear-train", onClearTrain);
      EventBus.off("yard-car-selected", onSelect);
      EventBus.off("yard-train-selected", onTrainSelect);
      EventBus.off("yard-add-to-train", onAdd);
      EventBus.off("yard-send-to-track", onSend);
      EventBus.off("yard-remove-from-train", onRemoveFromTrain);
      EventBus.off("yard-reorder-train", onReorder);
      EventBus.off("yard-edit-car", onEditCar);
      EventBus.off("yard-nav", onNav);
    };
  }, [dispatch, dispatchAll, engine]);

  return (
    <div style={VIEW_OVERLAY}>
      {/* Phaser owns selection, the crane/Send buttons AND the nav chrome, so
          everything here is just the toast floating over the shared canvas. */}
      <PhaserScene scene={YardScene} onSceneReady={handleSceneReady} />

      {/* "Build a train first" toast (same treatment as the Map's Track guard) */}
      {toast && (
        <div style={{
          position: "absolute",
          left: "50%",
          bottom: "8%",
          transform: "translateX(-50%)",
          zIndex: 30,
          padding: "10px 16px",
          background: "rgba(0,0,0,0.82)",
          border: "2px solid #ffd166",
          borderRadius: 8,
          color: "#ffd166",
          font: "400 10px/1.6 var(--font-label, 'Press Start 2P')",
          letterSpacing: "1px",
          textAlign: "center",
          pointerEvents: "none",
        }}>
          {toast}
        </div>
      )}
    </div>
  );
};
