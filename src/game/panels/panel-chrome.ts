// Shared modal panel chrome, touch-friendly keycap button, and React→Phaser ToolModel contract.
import Phaser from "phaser";
import { bindRelease } from "../chip-key.ts";
import { EventBus } from "../EventBus.ts";
import { headerPlateField, WORKSHOP_TOOL_MODAL } from "../scene-layout.ts";
import { MIN_TOUCH_PX } from "../game-dimensions.ts";
import { UI_ATLAS_KEY, UI_SPRITES, hasUiFrame, placeUiSprite, type UiSpriteDef } from "../ui-sprites.ts";
import type { EffectId, ThereminWave } from "../../core/types.ts";

export const FONT = "'Press Start 2P', monospace";
export const PANEL_BG = 0xe9d7ac;
export const PANEL_EDGE = 0x2b2440;
export const BTN_BG = 0x2a2118;
export const TEXT = "#e8dcc8";
export const INK = "#2b2440";

/** Press Start 2P glyph advance and row line-height multiples for font-independent sizing. */
export const FONT_ADVANCE_EM = 1.06;
export const FONT_LINE_EM = 1.45;

/** Dark ink on light button fills, cream on dark ones. */
export function labelColorFor(fill: number): string {
  const r = (fill >> 16) & 0xff, g = (fill >> 8) & 0xff, b = fill & 0xff;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.45 ? INK : TEXT;
}

export interface Box { x: number; y: number; w: number; h: number }

/** A rectangle on a plate, normalized to the plate's own canvas. */
export interface PlateRegion {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** Scene px per plate px for full-screen machine frames. */
export const FULL_TOOL_FRAME_SCALE = 0.7;

/** Backdrop dim behind full-screen tool consoles so Workshop buttons stay tucked away. */
export const FULL_TOOL_BACKDROP_ALPHA = 0.9;

/** Where full-screen machine consoles stand while open (leaving top for title plaque, bottom for DONE). */
export function fullToolBox(sw: number, sh: number): Box {
  return { x: sw * 0.012, y: sh * 0.083, w: sw * 0.976, h: sh * 0.82 };
}

/** What every tool panel needs to render, pushed from React on each change. */
export interface ToolModel {
  /** A take is running or being stored: DONE ends it and leaves the panel open. */
  readonly taking: boolean;
  readonly voice: { recording: boolean; hasClip: boolean; status: string; effects: readonly EffectId[]; onHome: boolean };
  readonly keys: { recording: boolean; hasClip: boolean; status: string; keyLabels: readonly string[]; onHome: boolean };
  readonly pads: readonly {
    id: string;
    label: string;
    emoji: string;
    color: string;
    group: "drum" | "tone" | "voice";
    badge: string;
    inCar: boolean;
  }[];
  readonly padsFull: boolean;
  readonly percussion: {
    readonly rows: readonly {
      id: string;
      emoji: string;
      icon: string | null;
      color: string;
      cells: readonly boolean[];
      muted: boolean;
    }[];
    readonly canAdd: boolean;
  };
  readonly magic: {
    recording: boolean;
    hasClip: boolean;
    onHome: boolean;
    status: string;
    wave: ThereminWave;
  };
  readonly melody: {
    active: boolean;
    title: string;
    keyLabels: readonly string[];
    cells: readonly (readonly boolean[])[];
    doubles: readonly (readonly boolean[])[];
    wobble: number;
    crunch: number;
    volume: number;
  };
}

export interface PanelButtonOptions {
  onRelease?: boolean;
  face?: string;
  tintFace?: boolean;
  bakedLabel?: boolean;
  icon?: string | null;
  caption?: string;
  captionCols?: number;
  /** Reserve the upper 70% of the keycap for a caller-drawn vector graphic alongside `caption`. */
  reserveIcon?: boolean;
}

// ── reusable pixel button ────────────────────────────────────────────────────
export class PanelButton {
  readonly container: Phaser.GameObjects.Container;
  private bg: Phaser.GameObjects.Rectangle;
  private label: Phaser.GameObjects.Text;
  private hit: Phaser.Geom.Rectangle;
  private enabled = true;
  private face: Phaser.GameObjects.Image | null = null;
  private faceDef: UiSpriteDef | null = null;
  private icon: Phaser.GameObjects.Image | null = null;
  private captioned = false;
  private captionCols = 0;

  resetPress?: () => void;
  private fill: number;

  constructor(
    scene: Phaser.Scene,
    text: string,
    onPress: () => void,
    fill = BTN_BG,
    opts: PanelButtonOptions = {},
  ) {
    this.fill = fill;
    this.bg = scene.add.rectangle(0, 0, 10, 10, fill).setStrokeStyle(3, PANEL_EDGE);
    this.label = scene.add
      .text(0, 0, text, { fontFamily: FONT, fontSize: "12px", color: labelColorFor(fill), align: "center" })
      .setOrigin(0.5);
    const kids: Phaser.GameObjects.GameObject[] = [this.bg];
    const faceDef = opts.face ? UI_SPRITES[opts.face] : undefined;
    if (faceDef && hasUiFrame(scene, faceDef.base)) {
      this.faceDef = faceDef;
      this.bg.setVisible(false);
      this.face = scene.add.image(0, 0, UI_ATLAS_KEY, faceDef.base).setOrigin(0.5);
      if (opts.tintFace) this.face.setTint(fill);
      kids.push(this.face);
      if (opts.bakedLabel) this.label.setText("");
    }
    kids.push(this.label);
    const hasAtlasIcon = hasUiFrame(scene, opts.icon);
    if (hasAtlasIcon) {
      this.icon = scene.add.image(0, 0, UI_ATLAS_KEY, opts.icon!).setOrigin(0.5);
      kids.push(this.icon);
    }
    if ((hasAtlasIcon || opts.reserveIcon) && opts.caption !== undefined) {
      this.label.setText(opts.caption);
      this.captioned = true;
      this.captionCols = opts.captionCols ?? opts.caption.length;
      this.label.setColor(TEXT).setStroke("#1a1210", 4);
    }
    this.container = scene.add.container(0, 0, kids).setData("focusName", opts.caption ?? text);
    this.hit = new Phaser.Geom.Rectangle(-5, -5, 10, 10);
    this.container.setInteractive(this.hit, Phaser.Geom.Rectangle.Contains);
    if (this.container.input) this.container.input.cursor = "pointer";
    const pressFace = () => {
      if (!opts.onRelease) this.container.setScale(0.94);
      if (this.face) this.face.setFrame(this.pressedFrame());
      else this.bg.setFillStyle(0xffffff, 0.18);
    };
    if (opts.onRelease) {
      this.resetPress = bindRelease(this.container, () => { if (this.enabled) onPress(); }, (pressed) => {
        if (pressed) pressFace();
        else this.rest();
      });
      return;
    }
    this.container
      .on("pointerdown", () => {
        if (!this.enabled) return;
        pressFace();
        onPress();
      })
      .on("pointerup", () => this.rest())
      .on("pointerout", () => this.rest());
  }

  private pressedFrame(): string {
    const s = this.faceDef?.states ?? {};
    return s["pressed"] ?? s["seated"] ?? this.faceDef?.base ?? "";
  }

  private rest(): void {
    this.container.setScale(1);
    if (this.face && this.faceDef) this.face.setFrame(this.latched ? this.pressedFrame() : this.faceDef.base);
    else this.bg.setFillStyle(this.fill, 1);
    this.latchRing?.setVisible(this.latched);
  }

  private latched = false;
  private latchRing?: Phaser.GameObjects.Rectangle;

  setLatched(on: boolean): void {
    if (on === this.latched) return;
    this.latched = on;
    if (!this.latchRing) {
      this.latchRing = this.container.scene.add
        .rectangle(0, 0, 10, 10)
        .setStrokeStyle(5, 0xffd166, 1)
        .setFillStyle(0xffd166, 0.12);
      this.container.addAt(this.latchRing, 0);
    }
    this.syncLatchRing();
    this.rest();
  }

  /** e2e seam: is this switch showing ON? */
  get isLatched(): boolean { return this.latched; }

  private syncLatchRing(): void {
    if (!this.latchRing) return;
    const w = this.face ? this.face.displayWidth : this.hit.width;
    const h = this.face ? this.face.displayHeight : this.hit.height;
    this.latchRing.setSize(w * 1.04, h * 1.04).setDisplayOrigin(w * 0.52, h * 0.52);
  }

  private minHit = 0;

  setMinHit(px: number): this {
    this.minHit = px;
    return this;
  }

  place(b: Box, fontPx = 12): void {
    this.bg.setSize(b.w, b.h);
    const hw = Math.max(b.w, this.minHit);
    const hh = Math.max(b.h, this.minHit);
    this.hit.setTo(-hw / 2, -hh / 2, hw, hh);
    this.container.setPosition(b.x + b.w / 2, b.y + b.h / 2);
    if (this.face && this.faceDef) placeUiSprite(this.face, this.faceDef, { x: 0, y: 0, width: b.w, height: b.h });
    const faceW = this.face ? this.face.displayWidth * 0.86 : b.w;
    const faceH = this.face ? this.face.displayHeight * 0.86 : b.h;

    const pad = Math.max(8, Math.min(faceW, faceH) * 0.12);
    const lines = this.label.text.split("\n");
    const cols = Math.max(1, ...lines.map((l) => l.length));
    const bandH = this.captioned ? faceH * 0.3 : faceH;
    const fit = Math.min(
      fontPx,
      (faceW - pad) / (Math.max(cols, this.captionCols) * FONT_ADVANCE_EM),
      (bandH - (this.captioned ? 0 : pad)) / (lines.length * FONT_LINE_EM),
    );
    const showCaption = this.captioned && fit >= 7;
    this.label.setVisible(!this.captioned || showCaption);
    this.label.setFontSize(Math.max(7, Math.floor(fit)));
    this.label.setWordWrapWidth(faceW - pad);
    this.label.setPosition(0, showCaption ? faceH / 2 - bandH / 2 : 0);
    if (this.icon) {
      const d = Math.min(b.w, b.h) * (showCaption ? 0.46 : 0.62);
      this.icon.setDisplaySize(d, d).setPosition(0, showCaption ? -faceH * 0.13 : 0);
    }
    this.syncLatchRing();
  }

  /** Inner square dimensions of the painted face (or button box), used by custom vector graphics. */
  get faceSpan(): { w: number; h: number } {
    return {
      w: this.face ? this.face.displayWidth : this.bg.width,
      h: this.face ? this.face.displayHeight : this.bg.height,
    };
  }

  setText(t: string): void {
    this.label.setText(t);
    if (t.length > 0) this.container.setData("focusName", t);
  }
  setFill(c: number): void {
    this.fill = c;
    this.bg.setFillStyle(c, 1);
    if (this.face) this.face.setTint(c);
    this.label.setColor(this.captioned ? TEXT : labelColorFor(c));
  }
  setVisible(v: boolean): void { this.container.setVisible(v); }
  setEnabled(v: boolean): void {
    this.enabled = v;
    this.container.setAlpha(v ? 1 : 0.4);
    this.container.setData("focusDisabled", !v);
  }
}

// ── base modal panel ──────────────────────────────────────────────────────────
export abstract class BaseToolPanel extends Phaser.GameObjects.Container {
  protected readonly toolId: string;
  protected backdrop: Phaser.GameObjects.Rectangle;
  protected shadow: Phaser.GameObjects.Rectangle;
  protected frame: Phaser.GameObjects.Rectangle;
  protected headerImg: Phaser.GameObjects.Image;
  protected titleText: Phaser.GameObjects.Text;
  protected closeBtn: PanelButton;
  protected doneBtn: PanelButton;
  protected inner: Box = { x: 0, y: 0, w: 0, h: 0 };
  private built = false;
  protected plateImg?: Phaser.GameObjects.Image | undefined;
  private plateHousing?: Phaser.GameObjects.Image;
  private plateDef?: UiSpriteDef | undefined;
  private plateHeightScale = 1;

  constructor(scene: Phaser.Scene, toolId: string, title: string) {
    super(scene, 0, 0);
    this.toolId = toolId;
    scene.add.existing(this);
    this.setDepth(50).setVisible(false);
    this.backdrop = scene.add
      .rectangle(0, 0, 10, 10, 0x000000, 0.62)
      .setOrigin(0)
      .setInteractive()
      .setData("focusBackdrop", true)
      .setData("focusBack", () => {
        const s = this.scene as { dismissPanel?: () => void };
        if (s.dismissPanel) s.dismissPanel();
        else EventBus.emit("tool-closed");
      });
    this.shadow = scene.add.rectangle(0, 0, 10, 10, PANEL_EDGE, 0.55).setOrigin(0);
    this.frame = scene.add.rectangle(0, 0, 10, 10, PANEL_BG, 1).setStrokeStyle(4, PANEL_EDGE).setOrigin(0);
    this.headerImg = scene.add
      .image(0, 0, UI_ATLAS_KEY, UI_SPRITES["panel-header-v2"]!.base)
      .setName(`workshop-tool:${toolId}:header`);
    this.titleText = scene.add
      .text(0, 0, title, { fontFamily: FONT, fontSize: "14px", color: INK })
      .setOrigin(0, 0.5)
      .setName(`workshop-tool:${toolId}:title`);
    this.closeBtn = new PanelButton(scene, "✕", () => EventBus.emit("tool-closed"), 0x7a2540, { onRelease: true, face: "btn-panel-close", bakedLabel: true });
    this.doneBtn = new PanelButton(scene, "DONE", () => this.onDone(), 0x2a5c2a, { onRelease: true, face: "btn-panel-done", bakedLabel: true });
    this.closeBtn.container.setName(`workshop-tool:${toolId}:close`);
    this.doneBtn.container.setName(`workshop-tool:${toolId}:done`);
    this.closeBtn.setMinHit(MIN_TOUCH_PX);
    this.doneBtn.setMinHit(MIN_TOUCH_PX);
    this.add([
      this.backdrop,
      this.shadow,
      this.frame,
      this.headerImg,
      this.titleText,
      this.closeBtn.container,
      this.doneBtn.container,
    ]);
  }

  override setVisible(value: boolean): this {
    if (!value) {
      this.closeBtn?.resetPress?.();
      this.doneBtn?.resetPress?.();
    }
    return super.setVisible(value);
  }

  protected onDone(): void {
    EventBus.emit("tool-closed");
  }

  layout(screenW: number, screenH: number): void {
    if (!this.built) { this.buildContent(); this.built = true; }
    this.backdrop.setSize(screenW, screenH).setPosition(0, 0);
    const m = WORKSHOP_TOOL_MODAL;
    const fx = screenW * m.x, fy = screenH * m.y, fw = screenW * m.w, fh = screenH * m.h;
    const drop = Math.max(4, Math.round(fh * 0.012));
    this.shadow.setSize(fw, fh).setPosition(fx + drop, fy + drop);
    this.frame.setSize(fw, fh).setPosition(fx, fy);
    const pad = Math.round(Math.min(fw, fh) * 0.05);
    this.inner = { x: fx + pad, y: fy + pad, w: fw - pad * 2, h: fh - pad * 2 };
    this.layoutContent();
    this.layoutSharedChrome();
  }

  protected shellBodyBounds(): Box {
    const img = this.plateImg;
    if (img) {
      return {
        x: img.x - img.displayWidth / 2,
        y: img.y - img.displayHeight / 2,
        w: img.displayWidth,
        h: img.displayHeight,
      };
    }
    return { x: this.frame.x, y: this.frame.y, w: this.frame.width, h: this.frame.height };
  }

  private layoutSharedChrome(): void {
    const body = this.shellBodyBounds();
    const headerH = Phaser.Math.Clamp(body.h * 0.13, 88, 132);
    const headerW = Math.min(body.w * 0.9, headerH * (2687 / 687));
    const headerTop = Math.max(10, body.y - headerH * 0.62);
    const plate = {
      x: body.x + body.w / 2,
      y: headerTop + headerH / 2,
      width: headerW,
      height: headerH,
    };
    placeUiSprite(this.headerImg, UI_SPRITES["panel-header-v2"]!, plate);
    const field = headerPlateField(plate);
    const fieldH = field.y1 - field.y0;
    const inset = Math.max(8, headerW * 0.018);
    const closeSz = Math.min(fieldH * 0.82, headerW * 0.13);
    this.closeBtn.place({
      x: field.x1 - inset - closeSz,
      y: field.y0 + (fieldH - closeSz) / 2,
      w: closeSz,
      h: closeSz,
    }, Math.round(closeSz * 0.45));
    const titleWidth = Math.max(1, field.x1 - closeSz - inset * 3 - field.x0);
    const titlePx = Math.max(12, Math.min(25, titleWidth / (this.titleText.text.length * FONT_ADVANCE_EM)));
    this.titleText
      .setColor(INK)
      .setFontSize(Math.floor(titlePx))
      .setPosition(field.x0 + inset, (field.y0 + field.y1) / 2);
    this.placeDone(body.x + body.w / 2, body.y + body.h, body.w);

    this.bringToTop(this.headerImg);
    this.bringToTop(this.titleText);
    this.bringToTop(this.closeBtn.container);
    this.bringToTop(this.doneBtn.container);
  }

  private placeDone(cx: number, bottomY: number, width: number): void {
    const basis = Math.min(width, 1650);
    const w = Math.max(190, basis * 0.26);
    const h = Math.max(66, basis * 0.085);
    const screenH = this.scene.scale.gameSize.height;
    const y = Math.min(bottomY + h * 0.22, screenH - h - 20);
    this.doneBtn.place({ x: cx - w / 2, y, w, h }, Math.round(h * 0.34));
  }

  protected mountPlate(key: string, heightScale = 1): void {
    const def = UI_SPRITES[key];
    if (!def || !hasUiFrame(this.scene, def.base)) return;
    this.frame.setVisible(false);
    this.shadow.setVisible(false);
    this.plateDef = def;
    this.plateHeightScale = heightScale;
    if (key === "panel-keys" || key === "panel-magic") {
      this.plateHousing = this.scene.add.image(0, 0, UI_ATLAS_KEY, "panel-voice");
      this.add(this.plateHousing);
    }
    this.plateImg = this.scene.add.image(0, 0, UI_ATLAS_KEY, def.base);
    this.add(this.plateImg);
  }

  protected placePlate(): ((r: PlateRegion) => Box) | null {
    const img = this.plateImg;
    const def = this.plateDef;
    if (!img || !def) return null;
    const f = this.frame;
    placeUiSprite(img, def, {
      x: f.x + f.width / 2,
      y: f.y + f.height / 2,
      width: f.width,
      height: f.height * this.plateHeightScale,
    });
    const left = img.x - (img.width / 2) * img.scaleX;
    this.plateHousing?.setPosition(img.x, img.y).setScale(img.scaleX, img.scaleY);
    const top = img.y - (img.height / 2) * img.scaleY;
    const iw = img.width * img.scaleX;
    const ih = img.height * img.scaleY;
    return (r) => ({
      x: left + r.x0 * iw,
      y: top + r.y0 * ih,
      w: (r.x1 - r.x0) * iw,
      h: (r.y1 - r.y0) * ih,
    });
  }

  protected abstract buildContent(): void;
  protected abstract layoutContent(): void;
  abstract apply(model: ToolModel): void;
}

/** Grow an image's tap area, centred on its art, to at least `minPx` scene px each way. */
export function padImageHit(img: Phaser.GameObjects.Image, minPx: number): void {
  const area = img.input?.hitArea as Phaser.Geom.Rectangle | undefined;
  if (!area) return;
  const w = Math.max(img.width, minPx / (Math.abs(img.scaleX) || 1));
  const h = Math.max(img.height, minPx / (Math.abs(img.scaleY) || 1));
  area.setTo((img.width - w) / 2, (img.height - h) / 2, w, h);
}

/** Split a plate region into an `cols`×`rows` grid of boxes, in reading order. */
export function gridIn(b: Box, cols: number, rows: number, gapFrac = 0.02): Box[] {
  const gx = b.w * gapFrac;
  const gy = b.h * gapFrac;
  const cw = (b.w - gx * (cols - 1)) / cols;
  const ch = (b.h - gy * (rows - 1)) / rows;
  return Array.from({ length: cols * rows }, (_, k) => ({
    x: b.x + (k % cols) * (cw + gx),
    y: b.y + Math.floor(k / cols) * (ch + gy),
    w: cw,
    h: ch,
  }));
}
