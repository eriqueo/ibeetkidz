// Melody piano-roll editor + control deck (WOBBLE / CRUNCH / LOUD / TWICE).
import Phaser from "phaser";
import plateCuts from "../../assets/plate-cuts.json";
import { EventBus } from "../EventBus.ts";
import { MIN_TOUCH_PX } from "../game-dimensions.ts";
import { buildPlateFrame, MELODY_FRAME } from "../plate-frame.ts";
import { UI_ATLAS_KEY, UI_SPRITES, hasUiFrame, placeUiSprite } from "../ui-sprites.ts";
import { MELODY_ROWS } from "../../core/scale.ts";
import { STEP_COUNT } from "../../core/types.ts";
import {
  BaseToolPanel,
  FONT,
  FULL_TOOL_BACKDROP_ALPHA,
  FULL_TOOL_FRAME_SCALE,
  TEXT,
  fullToolBox,
  padImageHit,
  type Box,
  type ToolModel,
} from "./panel-chrome.ts";

const MELODY_DECK = {
  tiles: plateCuts["panel-editor"].tiles,
  knobWobble: { x: 215, y: 1144, d: 200 },
  knobCrunch: { x: 466, y: 1144, d: 200 },
  fader: { x: 688, y0: 1049, y1: 1258, w: 67, slotW: 26 },
  toggle: { x: 935, y: 1166, w: 173 },
  wordY: 1296,
  wordX: [222, 463, 696, 935],
} as const;

export class MelodyEditorPanel extends BaseToolPanel {
  private rowLabels: Phaser.GameObjects.Text[] = [];
  private cells: Phaser.GameObjects.Rectangle[][] = [];
  private cellSplits: Phaser.GameObjects.Rectangle[][] = [];
  private cellOn: boolean[][] = [];
  private cellDouble: boolean[][] = [];
  private deckTiles: Phaser.GameObjects.Image[] = [];
  private plateFrame: Phaser.GameObjects.GameObject[] = [];
  private machineBox: Box = { x: 0, y: 0, w: 0, h: 0 };
  private knobWobble!: Phaser.GameObjects.Image;
  private knobCrunch!: Phaser.GameObjects.Image;
  private fader!: Phaser.GameObjects.Image;
  private levelFill!: Phaser.GameObjects.Rectangle;
  private levelFillW = 2;
  private toggle!: Phaser.GameObjects.Image;
  private toggleSquash = 0;
  private toggleTween?: Phaser.Tweens.Tween;
  private toggleRest = { x: 0, y: 0, scale: 1 };
  private values = { wobble: 0, crunch: 0, volume: 1 };
  private draggingKnob: string | null = null;
  private cancelKnobDrag: (() => void) | null = null;
  private doubleMode = false;
  private faderTrack = { y0: 0, y1: 0, x: 0 };

  constructor(scene: Phaser.Scene) { super(scene, "melody-editor", "Melody"); }

  private static readonly DECK_WORDS = ["WOBBLE", "CRUNCH", "LOUD", "TWICE"] as const;
  private deckWords: Phaser.GameObjects.Text[] = [];

  protected buildContent(): void {
    this.frame.setVisible(false);
    this.shadow.setVisible(false);
    this.backdrop.setFillStyle(0x000000, FULL_TOOL_BACKDROP_ALPHA);
    const plate = UI_SPRITES["panel-editor"]!;
    if (hasUiFrame(this.scene, plate.base)) {
      this.deckTiles = MELODY_DECK.tiles.map((t) =>
        this.scene.add.image(0, 0, UI_ATLAS_KEY, plate.base).setOrigin(0, 0).setCrop(t.x, t.y, t.w, t.h));
      this.add(this.deckTiles);
    }

    for (let r = 0; r < MELODY_ROWS; r++) {
      const degree = MELODY_ROWS - 1 - r;
      const label = this.scene.add.text(0, 0, "", { fontFamily: FONT, fontSize: "9px", color: "#e8dcc8" }).setOrigin(0.5);
      this.add(label);
      this.rowLabels.push(label);
      const rowCells: Phaser.GameObjects.Rectangle[] = [];
      const rowSplits: Phaser.GameObjects.Rectangle[] = [];
      const rowOn: boolean[] = [];
      const rowDouble: boolean[] = [];
      for (let s = 0; s < STEP_COUNT; s++) {
        const cell = this.scene.add.rectangle(0, 0, 10, 10, 0xf6efdc, 0.06).setStrokeStyle(1, 0xf6efdc, 0.16).setInteractive({ useHandCursor: true });
        const step = s;
        cell.on("pointerdown", () => {
          cell.setScale(0.85);
          if (this.doubleMode && this.cellOn[r]?.[step]) {
            EventBus.emit("tool-melody-double", step, degree);
          } else {
            EventBus.emit("tool-melody-toggle", step, degree);
          }
        });
        cell.on("pointerup", () => cell.setScale(1));
        cell.on("pointerout", () => cell.setScale(1));
        this.add(cell);
        const split = this.scene.add.rectangle(0, 0, 2, 10, 0x1b3c24, 1).setVisible(false);
        this.add(split);
        rowCells.push(cell);
        rowSplits.push(split);
        rowOn.push(false);
        rowDouble.push(false);
      }
      this.cells.push(rowCells);
      this.cellSplits.push(rowSplits);
      this.cellOn.push(rowOn);
      this.cellDouble.push(rowDouble);
    }

    const adjustKey = (
      key: "wobble" | "crunch" | "volume",
      emit: (v: number) => void,
      release?: (v: number) => void,
    ) => ({
      step: (delta: number): void => {
        const next = Phaser.Math.Clamp(Math.round((this.values[key] + delta * 0.1) * 10) / 10, 0, 1);
        if (Math.abs(next - this.values[key]) < 0.001) return;
        this.values[key] = next;
        emit(next);
        release?.(next);
      },
    });
    this.knobWobble = this.makeKnob("knob-wobble", "wobble", (v) => EventBus.emit("tool-lane-wobble", v))
      .setData("focusName", "melody:knob-wobble")
      .setData("focusAdjust", adjustKey("wobble", (v) => {
        EventBus.emit("tool-lane-wobble", v);
        this.knobWobble.setRotation((v - 0.5) * 4.2);
      }));
    this.knobCrunch = this.makeKnob("knob-crunch", "crunch", (v) => EventBus.emit("tool-lane-crunch", v))
      .setData("focusName", "melody:knob-crunch")
      .setData("focusAdjust", adjustKey("crunch", (v) => {
        EventBus.emit("tool-lane-crunch", v);
        this.knobCrunch.setRotation((v - 0.5) * 4.2);
      }));
    this.levelFill = this.scene.add.rectangle(0, 0, 2, 2, 0xffd166, 1).setOrigin(0.5, 1);
    this.fader = this.scene.add
      .image(0, 0, UI_ATLAS_KEY, UI_SPRITES["fader-handle"]!.base)
      .setInteractive({ useHandCursor: true })
      .setData("focusName", "melody:fader")
      .setData("focusAdjust", adjustKey(
        "volume",
        (v) => { EventBus.emit("tool-lane-volume", v); this.placeFader(); },
        (v) => EventBus.emit("tool-lane-volume-done", v),
      ));
    this.bindVerticalDrag(
      this.fader,
      "volume",
      (v) => {
        EventBus.emit("tool-lane-volume", v);
        this.placeFader();
      },
      (v) => EventBus.emit("tool-lane-volume-done", v),
    );
    this.toggle = this.scene.add
      .image(0, 0, UI_ATLAS_KEY, UI_SPRITES["toggle-double"]!.base)
      .setInteractive({ useHandCursor: true })
      .setData("focusName", "melody:toggle-double");
    this.toggle.on("pointerdown", () => {
      this.setDoubleMode(!this.doubleMode);
      this.kickToggle();
    });
    this.add([this.knobWobble, this.knobCrunch, this.levelFill, this.fader, this.toggle]);
    this.deckWords = MelodyEditorPanel.DECK_WORDS.map((word) =>
      this.scene.add.text(0, 0, word, { fontFamily: FONT, fontSize: "10px", color: TEXT }).setOrigin(0.5).setStroke("#1a1210", 4),
    );
    this.add(this.deckWords);
  }

  private setDoubleMode(on: boolean): void {
    this.doubleMode = on;
    this.renderToggle();
    this.refreshSplits();
    EventBus.emit("tool-melody-twice-mode", on);
  }

  override setVisible(value: boolean): this {
    if (!value) this.cancelKnobDrag?.();
    if (value && this.doubleMode) this.setDoubleMode(false);
    return super.setVisible(value);
  }

  override destroy(fromScene?: boolean): void {
    this.cancelKnobDrag?.();
    super.destroy(fromScene);
  }

  private kickToggle(): void {
    this.toggleTween?.remove();
    const state = { v: 1 };
    this.toggleTween = this.scene.tweens.add({
      targets: state,
      v: 0,
      duration: 240,
      ease: "Back.easeOut",
      onUpdate: () => {
        this.toggleSquash = state.v;
        this.renderToggle();
      },
      onComplete: () => {
        this.toggleSquash = 0;
        this.renderToggle();
      },
    });
  }

  private renderToggle(): void {
    if (!this.toggle) return;
    const def = UI_SPRITES["toggle-double"]!;
    this.toggle.setFrame(def.states[this.doubleMode ? "on" : "idle"] ?? def.base);
    const squash = 1 - this.toggleSquash * 0.22;
    this.toggle
      .setScale(this.toggleRest.scale, this.toggleRest.scale * squash)
      .setPosition(this.toggleRest.x, this.toggleRest.y);
  }

  private makeKnob(frame: string, key: "wobble" | "crunch", emit: (v: number) => void): Phaser.GameObjects.Image {
    const img = this.scene.add.image(0, 0, UI_ATLAS_KEY, UI_SPRITES[frame]!.base).setInteractive({ useHandCursor: true });
    this.bindVerticalDrag(img, key, (v) => {
      emit(v);
      img.setRotation((v - 0.5) * 4.2);
    });
    return img;
  }

  private bindVerticalDrag(
    img: Phaser.GameObjects.Image,
    key: "wobble" | "crunch" | "volume",
    onChange: (v: number) => void,
    onRelease?: (v: number) => void,
  ): void {
    img.on("pointerdown", (p: Phaser.Input.Pointer) => {
      this.cancelKnobDrag?.();
      const startY = (p.positionToCamera(this.scene.cameras.main) as Phaser.Math.Vector2).y;
      const startV = this.values[key];
      this.draggingKnob = key;
      let done = false;
      const move = (mp: Phaser.Input.Pointer): void => {
        if (mp.id !== p.id) return;
        const worldY = (mp.positionToCamera(this.scene.cameras.main) as Phaser.Math.Vector2).y;
        const v = Math.min(1, Math.max(0, startV + (startY - worldY) / 140));
        if (Math.abs(v - this.values[key]) > 0.01) {
          this.values[key] = v;
          onChange(v);
        }
      };
      const finish = (commit: boolean): void => {
        if (done) return;
        done = true;
        this.draggingKnob = null;
        if (this.cancelKnobDrag === cancel) this.cancelKnobDrag = null;
        this.scene?.input?.off("pointermove", move);
        this.scene?.input?.off("pointerup", onPointerUp);
        this.scene?.input?.off("pointerupoutside", onPointerUp);
        this.scene?.input?.off("gameout", cancel);
        if (commit) onRelease?.(this.values[key]);
      };
      const onPointerUp = (up: Phaser.Input.Pointer): void => { if (up.id === p.id) finish(true); };
      const cancel = (): void => finish(false);
      this.cancelKnobDrag = cancel;
      this.scene.input.on("pointermove", move);
      this.scene.input.on("pointerup", onPointerUp);
      this.scene.input.on("pointerupoutside", onPointerUp);
      this.scene.input.on("gameout", cancel);
    });
  }

  protected override shellBodyBounds(): Box {
    return this.machineBox;
  }

  private placeFader(): void {
    const t = this.faderTrack;
    this.fader.setPosition(t.x, t.y1 + (t.y0 - t.y1) * this.values.volume);
    this.levelFill.setPosition(t.x, t.y1).setSize(this.levelFillW, Math.max(1, t.y1 - this.fader.y));
  }

  protected layoutContent(): void {
    const { width: sw, height: sh } = this.scene.scale.gameSize;
    this.machineBox = fullToolBox(sw, sh);
    this.plateFrame.forEach((o) => o.destroy());
    const built = buildPlateFrame(this.scene, MELODY_FRAME, this.machineBox, FULL_TOOL_FRAME_SCALE);
    this.plateFrame = built.objects;
    this.addAt(this.plateFrame, 1);
    const field = built.inner;
    const gap = Math.max(10, field.w * 0.006);

    const D = MELODY_DECK;
    const k = (field.h - gap * (D.tiles.length + 1)) / D.tiles.reduce((sum, tile) => sum + tile.h, 0);
    const colW = Math.max(...D.tiles.map((t) => t.w)) * k;
    const colX = field.x + field.w - gap - colW;
    const tileAt = D.tiles.map((t, n) => ({
      x: colX + (colW - t.w * k) / 2,
      y: field.y + gap + n * (t.h * k + gap),
      t,
    }));
    tileAt.forEach(({ x, y, t }, n) => this.deckTiles[n]?.setScale(k).setPosition(x - t.x * k, y - t.y * k));
    const on = (n: number, px: number, py: number): { x: number; y: number } => {
      const a = tileAt[n]!;
      return { x: a.x + (px - a.t.x) * k, y: a.y + (py - a.t.y) * k };
    };

    const i = { x: field.x + gap, y: field.y + gap, w: colX - gap * 2 - field.x, h: field.h - gap * 2 };
    const labelW = Math.max(MIN_TOUCH_PX * 0.8, i.w * 0.05);
    const rowH = i.h / MELODY_ROWS;
    const cellW = (i.w - labelW) / STEP_COUNT;
    const pad = Math.min(cellW, rowH) * 0.12;
    for (let r = 0; r < MELODY_ROWS; r++) {
      const cy = i.y + (r + 0.5) * rowH;
      this.rowLabels[r]?.setPosition(i.x + labelW / 2, cy).setFontSize(Math.max(8, rowH * 0.32));
      for (let s = 0; s < STEP_COUNT; s++) {
        const cx = i.x + labelW + (s + 0.5) * cellW;
        const cell = this.cells[r]?.[s];
        cell?.setPosition(cx, cy).setSize(Math.max(2, cellW - pad), Math.max(2, rowH - pad));
        (cell?.input?.hitArea as Phaser.Geom.Rectangle | undefined)?.setTo(-pad / 2, -pad / 2, cellW, rowH);
        this.cellSplits[r]?.[s]?.setPosition(cx, cy).setSize(Math.max(2, cellW * 0.14), Math.max(2, rowH - pad));
      }
    }

    const knobD = D.knobWobble.d * k;
    const wob = on(0, D.knobWobble.x, D.knobWobble.y);
    const cru = on(1, D.knobCrunch.x, D.knobCrunch.y);
    placeUiSprite(this.knobWobble, UI_SPRITES["knob-wobble"]!, { x: wob.x, y: wob.y, width: knobD, height: knobD });
    placeUiSprite(this.knobCrunch, UI_SPRITES["knob-crunch"]!, { x: cru.x, y: cru.y, width: knobD, height: knobD });
    padImageHit(this.knobWobble, MIN_TOUCH_PX);
    padImageHit(this.knobCrunch, MIN_TOUCH_PX);
    this.knobWobble.setRotation((this.values.wobble - 0.5) * 4.2);
    this.knobCrunch.setRotation((this.values.crunch - 0.5) * 4.2);
    const toggleW = D.toggle.w * k;
    const tog = on(3, D.toggle.x, D.toggle.y);
    placeUiSprite(this.toggle, UI_SPRITES["toggle-double"]!, { x: tog.x, y: tog.y, width: toggleW, height: toggleW * 1.6 });
    padImageHit(this.toggle, MIN_TOUCH_PX);
    this.toggleRest = { x: this.toggle.x, y: this.toggle.y, scale: this.toggle.scaleX };
    this.renderToggle();
    const faderW = D.fader.w * k;
    const fDef = UI_SPRITES["fader-handle"]!;
    const [fx0, fy0, fx1, fy1] = fDef.content;
    const fH = faderW * (((fy1 - fy0) * 512) / ((fx1 - fx0) * 512));
    const top = on(2, D.fader.x, D.fader.y0);
    const bottom = on(2, D.fader.x, D.fader.y1);
    placeUiSprite(this.fader, fDef, { x: bottom.x, y: bottom.y, width: faderW, height: fH });
    padImageHit(this.fader, MIN_TOUCH_PX);
    this.faderTrack = { x: bottom.x, y0: top.y, y1: bottom.y };
    this.levelFillW = Math.max(2, D.fader.slotW * k);
    this.placeFader();
    this.deckWords.forEach((word, n) => {
      const at = on(n, D.wordX[n] ?? 0, D.wordY);
      word.setFontSize(Math.max(7, Math.round(colW * 0.11))).setPosition(at.x, at.y);
    });
  }

  apply(model: ToolModel): void {
    const m = model.melody;
    this.titleText.setText(m.title);
    for (let r = 0; r < MELODY_ROWS; r++) {
      const degree = MELODY_ROWS - 1 - r;
      this.rowLabels[r]?.setText(m.keyLabels[degree] ?? "");
      for (let s = 0; s < STEP_COUNT; s++) {
        const isOn = m.cells[degree]?.[s] ?? false;
        const isDouble = m.doubles[degree]?.[s] ?? false;
        if (isOn !== this.cellOn[r]?.[s] || isDouble !== this.cellDouble[r]?.[s]) {
          this.cellOn[r]![s] = isOn;
          this.cellDouble[r]![s] = isDouble;
          const cell = this.cells[r]?.[s];
          cell?.setFillStyle(isOn ? 0x06d6a0 : 0xf6efdc, isOn ? 1 : 0.06);
          cell?.setStrokeStyle(isDouble ? 3 : 1, isDouble ? 0xffd166 : 0x000000, isDouble ? 1 : 0.4);
          this.refreshSplit(r, s);
        }
      }
    }
    if (this.draggingKnob !== "wobble") {
      this.values.wobble = m.wobble;
      this.knobWobble?.setRotation((m.wobble - 0.5) * 4.2);
    }
    if (this.draggingKnob !== "crunch") {
      this.values.crunch = m.crunch;
      this.knobCrunch?.setRotation((m.crunch - 0.5) * 4.2);
    }
    if (this.draggingKnob !== "volume") {
      this.values.volume = m.volume;
      if (this.fader) this.placeFader();
    }
  }

  private refreshSplit(r: number, s: number): void {
    const split = this.cellSplits[r]?.[s];
    if (!split) return;
    const on = this.cellOn[r]?.[s] ?? false;
    const doubled = this.cellDouble[r]?.[s] ?? false;
    if (on && doubled) split.setVisible(true).setAlpha(1).setScale(1);
    else if (on && this.doubleMode) split.setVisible(true).setAlpha(0.22).setScale(0.5, 1);
    else split.setVisible(false);
  }

  private refreshSplits(): void {
    for (let r = 0; r < MELODY_ROWS; r++) {
      for (let s = 0; s < STEP_COUNT; s++) this.refreshSplit(r, s);
    }
  }
}
