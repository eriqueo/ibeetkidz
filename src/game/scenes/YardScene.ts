import Phaser from "phaser";
import { BackgroundScene } from "./BackgroundScene.ts";
import { EventBus } from "../EventBus.ts";
import { attachUndoToast, type UndoToast } from "../undo-toast.ts";
import { UndoRedoKeys } from "../undo-redo-keys.ts";
import { placeSpawn } from "../spawn-placement.ts";
import { SCENE_BG_V2 } from "../assets.ts";
import {
  TRACK_CAR_BODY_HEIGHT,
  TRACK_CAR_W,
  buildSideCarVisual,
  loadTrackCarSprites,
} from "../track-car-sprites.ts";
import { YARD_SIDINGS_V2, YARD_LAYOUT_V2, YARD_CRANE_BEAM_Y } from "../scene-layout.ts";
import { ChipKey, CHIP_KEY_INK } from "../chip-key.ts";
import { MIN_TOUCH_PX } from "../game-dimensions.ts";
// The pure slot arithmetic lives outside the scene so the unit suite can reach
// it — a real `import Phaser` cannot load under jsdom. Re-exported cleanly.
import {
  paletteSlot,
  trainSlot,
  trainStep,
  trainPageSize,
  clampTrainOffset,
  trainIndexAtX,
  moveTrainOrder,
  carFitScale,
  namePlateBox,
  type SlotRect,
} from "../yard-geometry.ts";
export {
  paletteSlot,
  trainSlot,
  trainStep,
  carFitScale,
  namePlateBox,
  TALLEST_CAR_BODY,
  PALETTE_DIR,
  type SlotRect,
} from "../yard-geometry.ts";
import { parseTiledLayer, type TiledSpawn } from "../TiledParser.ts";
import { loadUiSprites } from "../ui-sprites.ts";
import { spawnUiLayer, relayoutUiLayer, type UiElement } from "../ui-scene.ts";
import { CarNamePlate } from "../car-livery.ts";
import yardMap from "../../assets/maps/yard.json";
import type { CarType } from "../../core/types.ts";
import type { LaneGroup } from "../../core/lane-color.ts";

/** Default auto-generated car labels are redundant beside the painted road number. */
const DEFAULT_CAR_NAME = /^(Car|Loop)\s+\d+$/i;
/** Touch target minimum across all cars on iPad 1024x768 (`>= 48 CSS px`). */
const MIN_CAR_HIT_GAME_PX = 124;

/** A built car in the palette (left sidings). */
export interface YardCar {
  readonly id: string;
  readonly livery: number;
  readonly cargo: LaneGroup | null;
  readonly crew: readonly string[];
  readonly name: string;
  readonly carType: CarType;
}

/** A slot in the assembled train (top line). */
export interface YardTrainCar {
  readonly instanceId: string;
  readonly partId: string;
  readonly livery: number;
  readonly cargo: LaneGroup | null;
  readonly crew: readonly string[];
  readonly name: string;
  readonly carType: CarType;
  readonly muted: boolean;
}

/** A car on screen: painted side-view sprite container, plus optional custom name plate. */
interface CarToken {
  readonly car: Phaser.GameObjects.Container;
  readonly plate?: CarNamePlate | undefined;
  readonly slotScaleKind: "palette" | "train";
}

function sameCrew(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function samePalette(a: readonly YardCar[], b: readonly YardCar[]): boolean {
  return a.length === b.length && a.every((car, index) => {
    const next = b[index];
    return next !== undefined
      && car.id === next.id
      && car.livery === next.livery
      && car.cargo === next.cargo
      && car.name === next.name
      && car.carType === next.carType
      && sameCrew(car.crew, next.crew);
  });
}

function sameTrain(a: readonly YardTrainCar[], b: readonly YardTrainCar[]): boolean {
  return a.length === b.length && a.every((car, index) => {
    const next = b[index];
    return next !== undefined
      && car.instanceId === next.instanceId
      && car.partId === next.partId
      && car.livery === next.livery
      && car.cargo === next.cargo
      && car.name === next.name
      && car.carType === next.carType
      && car.muted === next.muted
      && sameCrew(car.crew, next.crew);
  });
}

export class YardScene extends BackgroundScene {
  static readonly KEY = "YardScene";

  private cars: YardCar[] = [];
  private train: YardTrainCar[] = [];
  private selectedId: string | null = null;
  private selectedTrainId: string | null = null;
  private paletteTokens = new Map<string, CarToken>();
  private trainTokens: CarToken[] = [];
  private busy = false; // a crane/departure tween is in flight — ignore presses
  private rebuildCount = 0;
  // Data-driven static chrome (yard.json): nav plaques + the interim action
  // strip, spawned by the generic Three-Zone engine. The action buttons are
  // labelled transparent hits over the strip's baked tiles until the individual
  // idle/pressed sprites land (ART_REQUESTS.md).
  private chromeSpawns: readonly TiledSpawn[] = [];
  private chrome: UiElement[] = [];

  /** The "put it back" offer. Public getter below is the e2e seam — it is how
   *  a test proves a kid can actually reach undo, which is the whole point. */
  private undoToast?: UndoToast;

  constructor() {
    super(YardScene.KEY);
  }

  preload(): void {
    this.loadBackground(SCENE_BG_V2.yard);
    loadTrackCarSprites(this);
    this.chromeSpawns = parseTiledLayer(yardMap, "ui-layer");
    loadUiSprites(this); // the one packed chrome multiatlas
  }

  create(): void {
    // Scene instances are reused. Shutdown kills in-flight tweens without
    // calling their completion handlers, so a visit must never inherit the
    // previous visit's animation latch.
    this.busy = false;
    this.pendingSlot = false;
    this.selectedTrainId = null;
    this.addBackground("contain");
    this.chrome = spawnUiLayer(this, this.chromeSpawns, {
      bgRect: this.backgroundRect,
      panelDepth: 1,
      hitDepth: 10,
    });
    this.couplers = this.add.graphics().setDepth(4.5);
    this.rebuild();
    this.bindIntents();
    // Dev-only seam for the scene editor (`?edit`). `editorHandle` is typed
    // `unknown` on BackgroundScene, so this scene still imports nothing from
    // `src/editor/` — the dependency arrow points one way only, and the whole
    // branch is compile-time dead in a production build.
    if (import.meta.env.DEV) {
      this.editorHandle = {
        mapName: "yard",
        layerName: "ui-layer",
        spawns: this.chromeSpawns,
        relayout: () => this.layoutChrome(),
        backgroundRect: () => this.backgroundRect,
        cameraSize: () => this.scale.gameSize,
      };
    }
    // "Undo everywhere": the offer chip. React classifies destruction in its
    // one dispatch funnel and emits over the bus, so this scene needs no
    // knowledge of WHICH commands destroy anything.
    this.undoToast = attachUndoToast(this);
    // UNDO and REDO, always on the header (card C6).
    this.undoRedo = new UndoRedoKeys(this, 12);
    this.buildScrollKeys();
    this.layout();
    this.announceReady();
  }

  private undoRedo?: UndoRedoKeys;

  /** Exposed for the e2e bridge: is the undo offer on screen, and for what. */
  get undoOffer(): { offering: boolean; lost: string } {
    return { offering: this.undoToast?.offering ?? false, lost: this.undoToast?.lost ?? "" };
  }

  /** The UNDO/REDO keys' state, for the e2e bridge. */
  get historyKeys(): { canUndo: boolean; canRedo: boolean } | null {
    return this.undoRedo?.state ?? null;
  }

  /** Authoritative scene-side model received through React's ready callback. */
  get debugModel(): {
    carCount: number;
    trainCount: number;
    trainIds: string[];
    selectedId: string | null;
    selectedRingIds: string[];
    selectedTrainId: string | null;
    selectedTrainRingIds: string[];
    busy: boolean;
    rebuildCount: number;
    trainOffset: number;
    shownTrainIds: string[];
    scroll: { shown: boolean; back: boolean; on: boolean };
  } {
    return {
      carCount: this.cars.length,
      trainCount: this.train.length,
      trainIds: this.train.map((slot) => slot.instanceId),
      selectedId: this.selectedId,
      selectedRingIds: [...this.paletteTokens.entries()]
        .filter(([, token]) =>
          (token.car.getData("ring") as Phaser.GameObjects.Graphics).visible)
        .map(([id]) => id),
      selectedTrainId: this.selectedTrainId,
      selectedTrainRingIds: this.train
        .filter((_slot, index) => {
          const token = this.trainTokens[index];
          return token !== undefined
            && (token.car.getData("ring") as Phaser.GameObjects.Graphics).visible;
        })
        .map((slot) => slot.instanceId),
      busy: this.busy,
      rebuildCount: this.rebuildCount,
      trainOffset: this.trainOffset,
      shownTrainIds: this.train
        .filter((_slot, index) => this.trainTokens[index]?.car.visible === true)
        .map((slot) => slot.instanceId),
      scroll: {
        shown: this.scrollKeys?.left.container.visible ?? false,
        back: this.scrollKeys?.left.isEnabled ?? false,
        on: this.scrollKeys?.right.isEnabled ?? false,
      },
    };
  }

  /** The first train car on show. A train longer than the painted straight
   *  scrolls instead of packing its cars on top of each other (card C6). */
  private trainOffset = 0;
  /** A crane lift is bringing one more car to the end of the line. */
  private pendingSlot = false;
  private couplers?: Phaser.GameObjects.Graphics;
  private scrollKeys?: { left: ChipKey; right: ChipKey };

  /** ◀ and ▶ at the ends of the assembly line, shown only when the train is
   *  longer than the line. Each moves the line most of a screenful, keeping
   *  one car in view so the kid can see where they are. */
  private buildScrollKeys(): void {
    const arrow = (dir: -1 | 1) => (g: Phaser.GameObjects.Graphics, size: number, cy: number): void => {
      const s = size * 0.22;
      g.fillStyle(CHIP_KEY_INK, 1).fillTriangle(dir * s, cy, -dir * s * 0.7, cy - s, -dir * s * 0.7, cy + s);
    };
    const scroll = (dir: -1 | 1): void => {
      if (this.busy) return;
      const page = trainPageSize(this.backgroundRect);
      this.trainOffset += dir * Math.max(1, page - 1);
      this.layout();
    };
    this.scrollKeys = {
      left: new ChipKey(this, { name: "yard-train-back", sprite: "btn-train-back", glyph: arrow(-1), onPress: () => scroll(-1) }, 12),
      right: new ChipKey(this, { name: "yard-train-on", sprite: "btn-train-on", glyph: arrow(1), onPress: () => scroll(1) }, 12),
    };
  }

  private layoutScrollKeys(r: SlotRect, count: number): void {
    const keys = this.scrollKeys;
    if (!keys) return;
    const page = trainPageSize(r);
    const overflow = count > page;
    keys.left.setVisible(overflow);
    keys.right.setVisible(overflow);
    if (!overflow) return;
    const a = YARD_LAYOUT_V2.assemblyLine;
    const size = Math.max(MIN_TOUCH_PX, r.height * 0.068);
    const cy = r.y + r.height * (a.y + a.h / 2) - size * 0.35;
    keys.left.place(r.x + r.width * a.x - size * 0.65, cy, size, size, MIN_TOUCH_PX);
    keys.right.place(r.x + r.width * (a.x + a.w) + size * 0.65, cy, size, size, MIN_TOUCH_PX);
    keys.left.setEnabled(this.trainOffset > 0);
    keys.right.setEnabled(this.trainOffset + page < count);
  }


  // YardScene owns the palette selection, so the animated/selection-aware action
  // intents are translated here: a Tiled "yard-add"/"yard-depart" tap runs the
  // crane / departure tween, whose onComplete emits the real React-facing event.
  private bindIntents(): void {
    const onAdd = (): void => {
      if (this.selectedId) this.animateCranePickup(this.selectedId);
      else this.flashPalette();
    };
    const onDepart = (): void => this.sendToTrack();
    EventBus.on("yard-add", onAdd);
    EventBus.on("yard-depart", onDepart);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      EventBus.off("yard-add", onAdd);
      EventBus.off("yard-depart", onDepart);
    });
  }

  /** React → scene: the palette, assembled train and authoritative active car.
   *  Keeping selection in the same push means a rebuild cannot leave the Yard
   *  showing no car while the project's active car is already known. */
  setCars(
    palette: YardCar[],
    train: YardTrainCar[],
    selectedId: string | null,
  ): void {
    const modelChanged = !samePalette(this.cars, palette) || !sameTrain(this.train, train);
    // A car just hitched lands on the end: scroll the line to show it.
    if (train.length > this.train.length && this.train.length > 0) this.trainOffset = Number.MAX_SAFE_INTEGER;
    this.cars = palette;
    this.train = train;
    this.selectedId = palette.some((car) => car.id === selectedId) ? selectedId : null;
    if (!this.ready) return;
    if (modelChanged) this.rebuild();
    else this.setSelectedPalette(this.selectedId);
  }

  setSelectedPalette(id: string | null): void {
    this.selectedId = id;
    this.paletteTokens.forEach((token, cid) => {
      (token.car.getData("ring") as Phaser.GameObjects.Graphics).setVisible(cid === id);
    });
    this.syncActionBarState();
  }

  /** Animate the crane lifting the chosen car from its siding up to the assembly line. */
  animatePickup(
    fromSlotIndex: number,
    toTrainIndex: number,
    onComplete: () => void,
  ): void {
    const r = this.backgroundRect;
    const car = this.cars[fromSlotIndex];
    if (!car || r.width === 0) {
      onComplete();
      return;
    }
    const from = paletteSlot(r, fromSlotIndex);
    // Scroll the line first, so the slot the crane lowers into is on show.
    this.pendingSlot = true;
    this.trainOffset = Number.MAX_SAFE_INTEGER;
    this.layout();
    const to = trainSlot(r, toTrainIndex, this.trainOffset);
    const liftY = r.y + r.height * YARD_CRANE_BEAM_Y;

    const built = buildSideCarVisual(this, {
      carType: car.carType,
      livery: car.livery,
      number: car.livery + 1,
      crew: car.crew,
    });
    const cableTop = built.topY - 90;
    const hookY = built.topY - 8;
    const cable = this.add.graphics();
    cable.lineStyle(5, 0x2a2433, 1).lineBetween(0, cableTop, 0, hookY);
    cable.fillStyle(0xe2a832, 1).fillRoundedRect(-14, hookY - 12, 28, 18, 4);
    const ghost = this.add.container(from.cx, from.cy, [cable, ...built.objects]);
    ghost.setScale(carFitScale(from)).setDepth(20);
    this.setTokenVisible(this.paletteTokens.get(car.id), false);

    this.tweens.chain({
      targets: ghost,
      tweens: [
        { y: liftY, duration: 320, ease: "Back.easeOut" },          // hoist up
        { x: to.cx, duration: 420, ease: "Sine.easeInOut" },        // travel across
        { y: to.cy, duration: 320, ease: "Bounce.easeOut" },        // lower onto line
      ],
      onComplete: () => {
        ghost.destroy();
        this.setTokenVisible(this.paletteTokens.get(car.id), true);
        this.pendingSlot = false;
        onComplete();
      },
    });
  }

  /** A car and its optional name chip show and hide together. */
  private setTokenVisible(token: CarToken | undefined, visible: boolean): void {
    token?.car.setVisible(visible);
    token?.plate?.setVisible(visible);
  }

  /** Add to Train: run the crane lift for `partId`; the dispatch happens only in
   *  the tween's onComplete (state follows the animation — never on press). */
  private animateCranePickup(partId: string): void {
    if (this.busy) return;
    const fromSlotIndex = this.cars.findIndex((c) => c.id === partId);
    if (fromSlotIndex < 0) return;
    this.busy = true;
    this.animatePickup(fromSlotIndex, this.train.length, () => {
      this.busy = false;
      EventBus.emit("yard-add-to-train", partId);
    });
  }

  /** Send to Track: slide the assembled train off-screen, then navigate. */
  private sendToTrack(): void {
    if (this.busy || this.train.length === 0) return;
    this.busy = true;
    this.animateDeparture(() => {
      this.busy = false;
      EventBus.emit("yard-send-to-track");
    });
  }

  private animateDeparture(onComplete: () => void): void {
    if (this.trainTokens.length === 0) {
      onComplete();
      return;
    }
    const r = this.backgroundRect;
    // A quick bob (the "toot-toot") then the whole train rolls off to the right.
    // Chips travel with their cars — they are siblings, not children.
    const targets = this.trainTokens.flatMap((t) => (t.plate ? [t.car, t.plate.container] : [t.car]));
    if (this.couplers) this.couplers.clear();
    this.tweens.chain({
      targets,
      tweens: [
        { y: "-=8", duration: 110, yoyo: true, ease: "Sine.easeOut" },
        { x: `+=${r.width * 1.2}`, duration: 650, ease: "Sine.easeIn" },
      ],
      onComplete,
    });
  }

  /** Visual no-op when Add is pressed with nothing selected: blink the palette. */
  private flashPalette(): void {
    this.paletteTokens.forEach((t) =>
      this.tweens.add({
        targets: t.plate ? [t.car, t.plate.container] : [t.car],
        alpha: { from: 1, to: 0.3 },
        yoyo: true,
        duration: 120,
        repeat: 1,
      }),
    );
  }

  protected onResize(): void {
    if (this.scene.isActive()) this.layout();
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private rebuild(): void {
    this.rebuildCount += 1;
    this.paletteTokens.forEach((t) => this.destroyToken(t));
    this.paletteTokens.clear();
    this.trainTokens.forEach((t) => this.destroyToken(t));
    this.trainTokens = [];

    const r = this.backgroundRect;
    this.cars.forEach((car, i) => {
      const token = this.makeCar(car, false);
      const s = carFitScale(paletteSlot(r, i));
      this.makePaletteInteractive(token.car, car.id, car.carType, s);
      this.paletteTokens.set(car.id, token);
    });
    this.train.forEach((slot, i) => {
      const token = this.makeCar(slot, true);
      const s = carFitScale(trainSlot(r, i, this.trainOffset));
      this.makeTrainDraggable(token.car, i, s);
      this.trainTokens.push(token);
    });
    // A selected car may have been removed; drop a stale highlight.
    if (this.selectedId && !this.paletteTokens.has(this.selectedId)) this.selectedId = null;
    const trainSelectionWentStale = this.selectedTrainId !== null
      && !this.train.some((slot) => slot.instanceId === this.selectedTrainId);
    if (trainSelectionWentStale) {
      this.selectedTrainId = null;
      EventBus.emit("yard-train-selected", null);
    }
    this.layout();
    this.setSelectedPalette(this.selectedId);
    this.setSelectedTrain(this.selectedTrainId);
    this.syncActionBarState();
  }

  /** Dim Yard bar controls that have no valid target while leaving tap triggers intact. */
  private syncActionBarState(): void {
    const canPaletteAct = this.selectedId !== null;
    const canRemoveSelected = this.selectedTrainId !== null;
    const hasTrain = this.train.length > 0;
    const states: Readonly<Record<string, boolean>> = {
      "btn-edit-car": canPaletteAct,
      "btn-add-to-train": canPaletteAct,
      "btn-remove-selected": canRemoveSelected,
      "btn-unhitch": hasTrain,
      "btn-clear-train": hasTrain,
      "btn-yard-track": hasTrain,
    };
    for (const element of this.chrome) {
      const enabled = states[element.spawn.id];
      if (enabled === undefined) continue;
      element.image?.setAlpha(enabled ? 1 : 0.44);
      element.image?.setData("focusDisabled", !enabled);
      if (element.image) {
        if (enabled) element.image.clearTint();
        else element.image.setTint(0xa89f92);
      }
    }
  }

  /** Compute a local hit rectangle in 300px basis coords guaranteed >= MIN_CAR_HIT_GAME_PX on iPad. */
  private carHitRect(carType: CarType, scale: number): Phaser.Geom.Rectangle {
    const h = TRACK_CAR_BODY_HEIGHT[carType];
    const safeScale = Math.max(0.25, scale);
    const minLocal = Math.ceil(MIN_CAR_HIT_GAME_PX / safeScale);
    const hitW = Math.max(TRACK_CAR_W + 30, minLocal);
    const hitH = Math.max(h + 44, minLocal);
    const cy = -h / 2;
    return new Phaser.Geom.Rectangle(-hitW / 2, cy - hitH / 2, hitW, hitH);
  }

  /** Make a palette car token tap-to-select. */
  private makePaletteInteractive(
    token: Phaser.GameObjects.Container,
    partId: string,
    carType: CarType,
    scale: number,
  ): void {
    const hit = this.carHitRect(carType, scale);
    token.setInteractive(hit, Phaser.Geom.Rectangle.Contains);
    if (token.input) token.input.cursor = "grab";
    token.setData("focusName", `yard-palette:${partId}`);
    token.on("pointerdown", () => this.selectPaletteCar(partId));
  }

  /** Drag a car along the assembly line to change where it sits in the train. */
  private makeTrainDraggable(
    token: Phaser.GameObjects.Container,
    index: number,
    scale: number,
  ): void {
    const slot = this.train[index];
    if (!slot) return;
    const hit = this.carHitRect(slot.carType, scale);
    token.setInteractive(hit, Phaser.Geom.Rectangle.Contains);
    if (token.input) token.input.cursor = "grab";
    token.setData("focusName", `yard-train:${index}`);
    token.setData("focusReorder", (dir: -1 | 1) => {
      if (this.busy) return;
      const to = Phaser.Math.Clamp(index + dir, 0, Math.max(0, this.train.length - 1));
      if (to === index) return;
      const order = moveTrainOrder(
        this.train.map((c) => c.instanceId),
        index,
        to,
      );
      EventBus.emit("yard-reorder-train", order);
    });
    this.input.setDraggable(token);
    const homeDepth = token.depth;
    let homeY = token.y;
    let armed = false;
    let dragged = false;

    token.on("pointerdown", () => { armed = true; dragged = false; homeY = token.y; });
    token.on("dragstart", () => { dragged = true; });
    token.on("pointerup", () => {
      const shouldSelect = armed && !dragged && !this.busy;
      armed = false;
      if (shouldSelect) this.selectTrainCar(slot.instanceId);
    });
    token.on("pointerout", () => { if (!dragged) armed = false; });

    token.on("drag", (_p: Phaser.Input.Pointer, dragX: number) => {
      token.setPosition(dragX, homeY - 14).setDepth(30);
    });

    token.on("dragend", () => {
      token.setDepth(homeDepth);
      const r = this.backgroundRect;
      const count = this.train.length;
      const to = trainIndexAtX(r, token.x, count, this.trainOffset);
      this.layout();
      if (to === index) return;
      const order = moveTrainOrder(
        this.train.map((c) => c.instanceId),
        index,
        to,
      );
      EventBus.emit("yard-reorder-train", order);
    });
  }

  /** Deselect the previous car, highlight + store the new one, tell React. */
  private selectPaletteCar(partId: string): void {
    if (this.busy) return;
    if (this.selectedTrainId !== null) {
      this.setSelectedTrain(null);
      EventBus.emit("yard-train-selected", null);
    }
    this.setSelectedPalette(partId);
    EventBus.emit("yard-car-selected", partId);
  }

  private selectTrainCar(instanceId: string): void {
    this.setSelectedTrain(instanceId);
    EventBus.emit("yard-train-selected", instanceId);
  }

  private setSelectedTrain(instanceId: string | null): void {
    this.selectedTrainId = instanceId;
    this.trainTokens.forEach((token, index) => {
      const slot = this.train[index];
      (token.car.getData("ring") as Phaser.GameObjects.Graphics)
        .setVisible(slot?.instanceId === instanceId);
    });
    this.syncActionBarState();
  }

  private layout(): void {
    const r = this.backgroundRect;
    const palettePitch = r.width * YARD_SIDINGS_V2.dx;
    this.cars.forEach((car, i) => {
      const token = this.paletteTokens.get(car.id);
      if (token) this.placeToken(token, r, paletteSlot(r, i), palettePitch);
    });
    const count = this.train.length;
    const trainPitch = trainStep(r);
    // While the crane carries a car in, the line makes room for its slot.
    this.trainOffset = clampTrainOffset(r, count + (this.pendingSlot ? 1 : 0), this.trainOffset);
    const page = trainPageSize(r);
    this.train.forEach((_slot, i) => {
      const token = this.trainTokens[i];
      if (!token) return;
      this.placeToken(token, r, trainSlot(r, i, this.trainOffset), trainPitch);
      this.setTokenVisible(token, i >= this.trainOffset && i < this.trainOffset + page);
    });
    this.drawCouplers(r, count, page);
    this.layoutScrollKeys(r, count);
    this.layoutChrome();
  }

  /** Subtle iron & brass drawbar couplers visually connecting hitched cars on the top rail. */
  private drawCouplers(r: SlotRect, count: number, page: number): void {
    const g = this.couplers;
    if (!g) return;
    g.clear();
    const first = this.trainOffset;
    const last = Math.min(count - 1, this.trainOffset + page - 1);
    for (let i = first; i < last; i += 1) {
      const left = trainSlot(r, i, this.trainOffset);
      const right = trainSlot(r, i + 1, this.trainOffset);
      const s = carFitScale(left);
      const halfBody = (TRACK_CAR_W * s) / 2;
      const x0 = left.cx + halfBody - 6 * s;
      const x1 = right.cx - halfBody + 6 * s;
      const y = left.cy - 44 * s;
      g.fillStyle(0x2b2440, 1).fillRect(x0, y - 5 * s, x1 - x0, 10 * s);
      g.fillStyle(0xd4a44a, 1).fillCircle((x0 + x1) / 2, y, 5 * s);
    }
  }

  /** Put a car on its rail and position its optional custom plate below. */
  private placeToken(
    token: CarToken,
    rect: SlotRect,
    slot: { cx: number; cy: number; w: number; h: number },
    pitchX: number,
  ): void {
    const s = carFitScale(slot);
    token.car.setPosition(slot.cx, slot.cy).setScale(s);
    const carType = token.car.getData("carType") as CarType | undefined;
    if (carType) {
      const hit = this.carHitRect(carType, s);
      token.car.input?.hitArea.setTo(hit.x, hit.y, hit.width, hit.height);
    }
    if (token.plate) {
      const box = namePlateBox(rect, slot, pitchX);
      token.plate.layout(box.cx, box.cy, box.w, box.h, box.maxW);
    }
  }

  private layoutChrome(): void {
    const r = this.backgroundRect;
    if (r.width === 0) return;
    relayoutUiLayer(this.chrome, r, this.scale.gameSize);
    const anchor = this.chromeSpawns.find((s) => s.id === "undo-redo");
    if (anchor) this.undoRedo?.place(placeSpawn(anchor, r, this.scale.gameSize));
  }

  private destroyToken(token: CarToken): void {
    token.car.destroy();
    token.plate?.destroy();
  }

  /** Build a painted side-view car token with dark-rimmed high-contrast selection cradle and optional custom nameplate. */
  private makeCar(
    car: { name: string; carType: CarType; livery: number; cargo: LaneGroup | null; crew: readonly string[]; muted?: boolean },
    isTrain: boolean,
  ): CarToken {
    const built = buildSideViewCar(this, car);
    const ringColor = isTrain ? 0x06d6a0 : 0xffe970;
    const h = built.bodyHeight;
    const ring = this.add.graphics();
    // High-contrast dark-rimmed spotlight cradle sized to stay crisp at ~0.38x siding scale.
    const bw = built.bodyWidth + 32;
    const topY = Math.min(-h - 18, built.topY - 14);
    const boxH = -topY + 14;
    ring.fillStyle(0x1a121f, 0.36).fillRoundedRect(-bw / 2, topY, bw, boxH, 16);
    ring.fillStyle(ringColor, 0.24).fillRoundedRect(-bw / 2 + 4, topY + 4, bw - 8, boxH - 8, 12);
    ring.fillStyle(0x1a121f, 0.9).fillRoundedRect(-bw / 2, -10, bw, 20, 9);
    ring.fillStyle(ringColor, 1).fillRoundedRect(-bw / 2 + 4, -6, bw - 8, 12, 6);
    const arm = 50;
    const drawBrackets = (lineW: number, col: number, alpha: number): void => {
      ring.lineStyle(lineW, col, alpha);
      ring.beginPath()
        .moveTo(-bw / 2, topY + arm).lineTo(-bw / 2, topY).lineTo(-bw / 2 + arm, topY)
        .moveTo(bw / 2 - arm, topY).lineTo(bw / 2, topY).lineTo(bw / 2, topY + arm)
        .moveTo(-bw / 2, 14 - arm).lineTo(-bw / 2, 14).lineTo(-bw / 2 + arm, 14)
        .moveTo(bw / 2 - arm, 14).lineTo(bw / 2, 14).lineTo(bw / 2, 14 - arm)
        .strokePath();
    };
    drawBrackets(20, 0x1a121f, 0.9);
    drawBrackets(10, ringColor, 1);
    ring.setVisible(false);

    const c = this.add.container(0, 0, [ring, ...built.objects]);
    c.setData("ring", ring);
    c.setData("carType", car.carType);
    c.setDepth(isTrain ? 5 : 4);

    // Only show a nameplate when the child gave this car a custom name; the
    // painted road number already names Car 1..10 cleanly without pill clutter.
    const hasCustomName = !DEFAULT_CAR_NAME.test(car.name.trim());
    const plate = hasCustomName ? new CarNamePlate(this, car.name) : undefined;
    plate?.setDepth(6);
    return { car: c, plate, slotScaleKind: isTrain ? "train" : "palette" };
  }
}

function buildSideViewCar(
  scene: Phaser.Scene,
  car: { carType: CarType; livery: number; crew: readonly string[]; muted?: boolean },
) {
  return buildSideCarVisual(scene, {
    carType: car.carType,
    livery: car.livery,
    number: car.livery + 1,
    crew: car.crew,
    muted: car.muted ?? false,
  });
}
