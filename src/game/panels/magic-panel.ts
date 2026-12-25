// Magic Pad panel: theremin XY surface, vector-curve oscillator keycaps, and loop capture.
import Phaser from "phaser";
import { EventBus } from "../EventBus.ts";
import { MIN_TOUCH_PX } from "../game-dimensions.ts";
import type { ThereminWave } from "../../core/types.ts";
import {
  BaseToolPanel,
  FONT,
  PanelButton,
  TEXT,
  gridIn,
  type Box,
  type ToolModel,
} from "./panel-chrome.ts";
import { RecordLamp } from "./record-lamp.ts";

const WAVES: { wave: ThereminWave; label: string; color: number }[] = [
  { wave: "triangle", label: "Soft", color: 0x3a6a8c },
  { wave: "sine", label: "Smooth", color: 0x2a7a62 },
  { wave: "square", label: "Buzzy", color: 0x7a4a9c },
  { wave: "sawtooth", label: "Sharp", color: 0xa84a2a },
];

const WAVE_CAPTION_COLS = Math.max(...WAVES.map((w) => w.label.length));

function drawWaveformCurve(
  g: Phaser.GameObjects.Graphics,
  wave: ThereminWave,
  faceSpan: { w: number; h: number },
): void {
  g.clear();
  const faceSz = Math.min(faceSpan.w, faceSpan.h);
  if (!(faceSz > 0)) return;
  const hw = faceSz * 0.28;
  const hh = faceSz * 0.14;
  const cy = -faceSz * 0.14;

  const pts: Phaser.Math.Vector2[] = [];
  if (wave === "triangle") {
    pts.push(
      new Phaser.Math.Vector2(-hw, cy + hh),
      new Phaser.Math.Vector2(-hw * 0.5, cy - hh),
      new Phaser.Math.Vector2(0, cy + hh),
      new Phaser.Math.Vector2(hw * 0.5, cy - hh),
      new Phaser.Math.Vector2(hw, cy + hh),
    );
  } else if (wave === "sine") {
    const N = 20;
    for (let k = 0; k <= N; k++) {
      const u = k / N;
      const x = -hw + u * hw * 2;
      const y = cy - Math.sin(u * Math.PI * 2) * hh;
      pts.push(new Phaser.Math.Vector2(x, y));
    }
  } else if (wave === "square") {
    pts.push(
      new Phaser.Math.Vector2(-hw, cy + hh),
      new Phaser.Math.Vector2(-hw, cy - hh),
      new Phaser.Math.Vector2(0, cy - hh),
      new Phaser.Math.Vector2(0, cy + hh),
      new Phaser.Math.Vector2(hw, cy + hh),
      new Phaser.Math.Vector2(hw, cy - hh),
    );
  } else {
    // sawtooth
    pts.push(
      new Phaser.Math.Vector2(-hw, cy + hh),
      new Phaser.Math.Vector2(0, cy - hh),
      new Phaser.Math.Vector2(0, cy + hh),
      new Phaser.Math.Vector2(hw, cy - hh),
      new Phaser.Math.Vector2(hw, cy + hh),
    );
  }

  g.lineStyle(Math.max(4, faceSz * 0.055), 0x1a1210, 0.9);
  g.strokePoints(pts, false);
  g.lineStyle(Math.max(2, faceSz * 0.032), 0xffe9b0, 1);
  g.strokePoints(pts, false);
}

export class MagicToolPanel extends BaseToolPanel {
  private static readonly PLATE = {
    waves: { x0: 0.097, y0: 0.105, x1: 0.897, y1: 0.245 },
    xy: { x0: 0.135, y0: 0.316, x1: 0.877, y1: 0.742 },
    record: { x0: 0.105, y0: 0.78, x1: 0.48, y1: 0.895 },
    send: { x0: 0.513, y0: 0.78, x1: 0.895, y1: 0.895 },
  } as const;

  private zone!: Phaser.GameObjects.Rectangle;
  private dot!: Phaser.GameObjects.Arc;
  private hint!: Phaser.GameObjects.Text;
  private waveBtns: { wave: ThereminWave; btn: PanelButton; gfx: Phaser.GameObjects.Graphics }[] = [];
  private recordBtn!: PanelButton;
  private lamp!: RecordLamp;
  private pending = false;
  private taking = false;
  /** The finger playing the pad. Others may rest on the screen or press buttons. */
  private finger: Phaser.Input.Pointer | null = null;
  private zoneBox: Box = { x: 0, y: 0, w: 0, h: 0 };
  private cursorX = 0.5;
  private cursorY = 0.5;
  private padActive = false;
  private activeWave: ThereminWave = "triangle";

  constructor(scene: Phaser.Scene) { super(scene, "theremin-xy", "Magic Pad"); }

  protected buildContent(): void {
    this.mountPlate("panel-magic");
    this.zone = (this.plateImg
      ? this.scene.add.rectangle(0, 0, 10, 10, 0x2a1f3a, 0).setOrigin(0).setInteractive()
      : this.scene.add.rectangle(0, 0, 10, 10, 0x2a1f3a, 0.9).setStrokeStyle(3, 0x8338ec).setOrigin(0).setInteractive())
      .setData("focusKind", "xy-pad")
      .setData("focusName", "magic:xy-pad")
      .setData("focusXyPad", this);
    this.dot = this.scene.add.circle(0, 0, 10, 0xffd166).setVisible(false);
    this.hint = this.scene.add.text(0, 0, "Drag your finger to play!", { fontFamily: FONT, fontSize: "10px", color: TEXT, align: "center" }).setOrigin(0.5);
    this.zone.on("pointerdown", (p: Phaser.Input.Pointer) => {
      if (this.finger && this.finger !== p && this.finger.isDown) return;
      this.finger = p;
      this.emitPointer("down", p);
    });
    this.scene.input.on("pointermove", (p: Phaser.Input.Pointer) => { if (p === this.finger && this.visible) this.emitPointer("move", p); });
    this.scene.input.on("pointerup", (p: Phaser.Input.Pointer) => {
      if (p !== this.finger) return;
      this.finger = null;
      this.dot.setVisible(false);
      EventBus.emit("tool-magic-pointer", "up", 0, 0);
    });
    this.waveBtns = WAVES.map((w) => {
      const btn = new PanelButton(
        this.scene,
        w.label,
        () => EventBus.emit("tool-magic-wave", w.wave),
        w.color,
        { face: "pad-key", tintFace: true, caption: w.label, captionCols: WAVE_CAPTION_COLS, reserveIcon: true },
      );
      const gfx = this.scene.add.graphics();
      btn.container.add(gfx);
      return { wave: w.wave, btn, gfx };
    });
    this.recordBtn = new PanelButton(this.scene, "RECORD", () => EventBus.emit("tool-magic-record"), 0x7a2540);
    this.recordBtn.setMinHit(MIN_TOUCH_PX);
    this.lamp = new RecordLamp(this.scene, this.recordBtn);
    this.add([this.zone, this.dot, this.hint, ...this.waveBtns.map((w) => w.btn.container), this.recordBtn.container]);
  }

  protected override onDone(): void {
    if (this.taking) {
      EventBus.emit("tool-magic-record");
      return;
    }
    if (this.pending) EventBus.emit("tool-magic-send");
    EventBus.emit("tool-closed");
  }

  private emitPointer(phase: "down" | "move" | "up", p: Phaser.Input.Pointer): void {
    const world = p.positionToCamera(this.scene.cameras.main) as Phaser.Math.Vector2;
    const x = Phaser.Math.Clamp((world.x - this.zoneBox.x) / this.zoneBox.w, 0, 1);
    const y = Phaser.Math.Clamp((world.y - this.zoneBox.y) / this.zoneBox.h, 0, 1);
    this.dot.setVisible(true).setPosition(this.zoneBox.x + x * this.zoneBox.w, this.zoneBox.y + y * this.zoneBox.h);
    EventBus.emit("tool-magic-pointer", phase, x, y);
  }

  protected layoutContent(): void {
    const i = this.inner;
    const at = this.placePlate();
    const P = MagicToolPanel.PLATE;
    const bgap = i.w * 0.04, bw = (i.w - bgap) / 2, bh = i.h * 0.16, by = i.y + i.h * 0.78;
    const waves = at ? at(P.waves) : { x: i.x, y: i.y, w: i.w, h: i.h * 0.14 };
    const recA = at ? at(P.record) : { x: i.x, y: by, w: bw, h: bh };
    const recB = at ? at(P.send) : { x: i.x + bw + bgap, y: by, w: bw, h: bh };
    const rec = { x: recA.x, y: recA.y, w: recB.x + recB.w - recA.x, h: recA.h };

    gridIn(waves, this.waveBtns.length, 1).forEach((b, k) => {
      const entry = this.waveBtns[k];
      if (!entry) return;
      entry.btn.place(b, Math.max(9, b.h * 0.2));
      drawWaveformCurve(entry.gfx, entry.wave, entry.btn.faceSpan);
    });
    this.zoneBox = at ? at(P.xy) : { x: i.x, y: i.y + i.h * 0.18, w: i.w, h: i.h * 0.55 };
    this.zone.setSize(this.zoneBox.w, this.zoneBox.h).setPosition(this.zoneBox.x, this.zoneBox.y);
    this.hint.setPosition(this.zoneBox.x + this.zoneBox.w / 2, this.zoneBox.y + this.zoneBox.h / 2).setFontSize(Math.max(9, i.h * 0.03));
    this.dot.setRadius(Math.max(6, i.w * 0.012));
    this.recordBtn.place(rec, Math.max(10, rec.h * 0.28));
    this.lamp.place(rec);
  }

  apply(model: ToolModel): void {
    const m = model.magic;
    this.activeWave = m.wave;
    this.recordBtn.setText(m.recording ? "STOP" : "RECORD");
    this.recordBtn.setFill(m.recording ? 0xb03050 : 0x7a2540);
    this.lamp.setOn(m.recording);
    this.hint.setText(m.status);
    this.waveBtns.forEach(({ wave, btn }) => btn.setLatched(wave === m.wave));
    this.pending = m.hasClip && !m.onHome;
    this.taking = model.taking;
  }

  override setVisible(value: boolean): this {
    if (!value && this.padActive) {
      this.padActive = false;
      this.dot.setVisible(false);
      EventBus.emit("tool-magic-pointer", "up", this.cursorX, this.cursorY);
    }
    if (!value && this.finger) {
      this.finger = null;
      this.dot.setVisible(false);
      EventBus.emit("tool-magic-pointer", "up", 0, 0);
    }
    return super.setVisible(value);
  }

  setPadCursor(nx: number, ny: number, active: boolean): void {
    this.cursorX = Phaser.Math.Clamp(nx, 0, 1);
    this.cursorY = Phaser.Math.Clamp(ny, 0, 1);
    this.dot.setVisible(active).setPosition(
      this.zoneBox.x + this.cursorX * this.zoneBox.w,
      this.zoneBox.y + this.cursorY * this.zoneBox.h,
    );
    if (active) {
      const phase = this.padActive ? "move" : "down";
      this.padActive = true;
      EventBus.emit("tool-magic-pointer", phase, this.cursorX, this.cursorY);
    } else if (this.padActive) {
      this.padActive = false;
      EventBus.emit("tool-magic-pointer", "up", this.cursorX, this.cursorY);
    }
  }

  nudgePadCursor(dx: number, dy: number, active: boolean): void {
    this.setPadCursor(this.cursorX + dx, this.cursorY + dy, active);
  }

  stepWave(delta: -1 | 1): void {
    const idx = Math.max(0, WAVES.findIndex((w) => w.wave === this.activeWave));
    const next = WAVES[(idx + delta + WAVES.length) % WAVES.length];
    if (next) EventBus.emit("tool-magic-wave", next.wave);
  }

  selectWaveIndex(idx: number): void {
    const entry = WAVES[idx];
    if (entry) EventBus.emit("tool-magic-wave", entry.wave);
  }
}
