// Voice-recording Workshop panels: My Voice (effect rack) and Voice Keys (pitched sampler).
import Phaser from "phaser";
import { EventBus } from "../EventBus.ts";
import { MELODY_ROWS } from "../../core/scale.ts";
import type { EffectId } from "../../core/types.ts";
import {
  BaseToolPanel,
  FONT,
  INK,
  PanelButton,
  TEXT,
  gridIn,
  type Box,
  type ToolModel,
} from "./panel-chrome.ts";

function fxIconFrame(id: string): string {
  return `fx-${id.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
}

const FX_TILES: { id: EffectId; label: string; color: number }[] = [
  { id: "reverse", label: "Backwards", color: 0xff5d8f },
  { id: "pitchUp", label: "Chipmunk", color: 0xffd166 },
  { id: "pitchDown", label: "Monster", color: 0x8338ec },
  { id: "robot", label: "Robot", color: 0x3a86ff },
  { id: "echo", label: "Echo", color: 0x06d6a0 },
  { id: "crazy", label: "CRAZY!", color: 0xfb5607 },
];

const FX_CAPTION_COLS = Math.max(...FX_TILES.map((t) => t.label.length));

/** The record button's light: dark red when the mic is off, blinking bright red while
 *  it is on. A child who can't read STOP can still see that something is listening. */
class RecordLamp {
  private readonly dot: Phaser.GameObjects.Arc;
  private blink?: Phaser.Tweens.Tween | undefined;

  constructor(private readonly scene: Phaser.Scene, button: PanelButton) {
    this.dot = scene.add.circle(0, 0, 10, LAMP_OFF).setStrokeStyle(4, 0x1a1210);
    button.container.add(this.dot);
  }

  place(button: Box): void {
    this.dot.setRadius(button.h * 0.2).setX(-button.w * 0.38);
  }

  setOn(on: boolean): void {
    if (on === !!this.blink) return;
    this.blink?.remove();
    this.blink = on
      ? this.scene.tweens.add({ targets: this.dot, scale: 1.25, duration: 400, yoyo: true, repeat: -1 })
      : undefined;
    this.dot.setScale(1).setFillStyle(on ? LAMP_ON : LAMP_OFF);
  }
}
const LAMP_OFF = 0x8c2a2a;
const LAMP_ON = 0xff3b30;

// ── My Voice ──────────────────────────────────────────────────────────────────
export class VoiceToolPanel extends BaseToolPanel {
  private static readonly PLATE = {
    record: { x0: 0.285, y0: 0.135, x1: 0.832, y1: 0.275 },
    statusY: 0.318,
    fx: { x0: 0.126, y0: 0.359, x1: 0.876, y1: 0.766 },
    sendA: { x0: 0.105, y0: 0.786, x1: 0.491, y1: 0.9 },
    sendB: { x0: 0.52, y0: 0.786, x1: 0.903, y1: 0.9 },
  } as const;

  private recordBtn!: PanelButton;
  private lamp!: RecordLamp;
  private status!: Phaser.GameObjects.Text;
  private fxBtns: { id: EffectId; btn: PanelButton }[] = [];
  private static readonly FX_SOCKETS = [0, 1, 2, 3, 5, 6] as const;
  private playBtn!: PanelButton;
  private sendBtn!: PanelButton;

  constructor(scene: Phaser.Scene) { super(scene, "record-voicefx", "My Voice"); }

  protected buildContent(): void {
    this.mountPlate("panel-voice");
    this.recordBtn = new PanelButton(this.scene, "RECORD", () => {}, 0x7a2540);
    this.recordBtn.container
      .on("pointerdown", () => EventBus.emit("tool-voice-record", true))
      .on("pointerup", () => EventBus.emit("tool-voice-record", false))
      .on("pointerout", () => EventBus.emit("tool-voice-record", false));
    this.lamp = new RecordLamp(this.scene, this.recordBtn);
    this.status = this.scene.add.text(0, 0, "", { fontFamily: FONT, fontSize: "10px", color: this.plateImg ? TEXT : INK, align: "center" }).setOrigin(0.5);
    this.fxBtns = FX_TILES.map((t) => ({
      id: t.id,
      btn: new PanelButton(
        this.scene,
        t.label,
        () => EventBus.emit("tool-voice-fx", t.id),
        t.color,
        { face: "pad-key", tintFace: true, icon: fxIconFrame(t.id), caption: t.label, captionCols: FX_CAPTION_COLS },
      ),
    }));
    this.playBtn = new PanelButton(this.scene, "PLAY IT", () => EventBus.emit("tool-voice-play"), 0x2a4a6c);
    this.sendBtn = new PanelButton(this.scene, "PUT IN CAR", () => EventBus.emit("tool-voice-send"), 0x2a5c2a);
    this.add([this.recordBtn.container, this.status, ...this.fxBtns.map((f) => f.btn.container), this.playBtn.container, this.sendBtn.container]);
  }

  protected layoutContent(): void {
    const i = this.inner;
    const at = this.placePlate();
    const P = VoiceToolPanel.PLATE;
    const rec = at ? at(P.record) : { x: i.x, y: i.y, w: i.w, h: i.h * 0.2 };
    const statusY = at ? at({ ...P.record, y0: P.statusY, y1: P.statusY }).y : i.y + i.h * 0.27;
    const fx = at ? at(P.fx) : { x: i.x, y: i.y + i.h * 0.33, w: i.w, h: i.h * 0.42 };
    const sgap = i.w * 0.04, sw = (i.w - sgap) / 2, sh = i.h * 0.16, sy = i.y + i.h * 0.8;
    const sendA = at ? at(P.sendA) : { x: i.x, y: sy, w: sw, h: sh };
    const sendB = at ? at(P.sendB) : { x: i.x + sw + sgap, y: sy, w: sw, h: sh };

    this.recordBtn.place(rec, Math.max(11, rec.h * 0.22));
    this.lamp.place(rec);
    this.status.setPosition(i.x + i.w / 2, statusY).setFontSize(Math.max(9, i.h * 0.03));
    const sockets = gridIn(fx, 4, 2);
    VoiceToolPanel.FX_SOCKETS.forEach((socket, k) => {
      const b = sockets[socket];
      if (b) this.fxBtns[k]?.btn.place(b, Math.max(9, b.h * 0.18));
    });
    this.playBtn.place(sendA, Math.max(10, sendA.h * 0.3));
    this.sendBtn.place(sendB, Math.max(10, sendB.h * 0.3));
  }

  apply(model: ToolModel): void {
    const v = model.voice;
    this.recordBtn.setText(v.recording ? "STOP" : v.hasClip ? "RECORD AGAIN" : "RECORD");
    this.recordBtn.setLatched(v.recording);
    this.lamp.setOn(v.recording);
    this.status.setText(v.status);
    this.fxBtns.forEach(({ id, btn }) => {
      btn.setVisible(v.hasClip);
      btn.setLatched(v.effects.includes(id));
    });
    this.playBtn.setVisible(v.hasClip);
    this.sendBtn.setVisible(v.hasClip);
    this.sendBtn.setEnabled(!v.onHome);
  }

  /** e2e seam: which effect switches show ON. */
  get effectsShownOn(): EffectId[] {
    return this.fxBtns.filter(({ btn }) => btn.isLatched).map(({ id }) => id);
  }
}

// ── Voice Keys ────────────────────────────────────────────────────────────────
export class VoiceKeysToolPanel extends BaseToolPanel {
  private static readonly PLATE = {
    record: { x0: 0.285, y0: 0.14, x1: 0.832, y1: 0.278 },
    statusY: 0.322,
    keys: { x0: 0.118, y0: 0.364, x1: 0.884, y1: 0.772 },
    send: { x0: 0.135, y0: 0.788, x1: 0.868, y1: 0.888 },
  } as const;

  private recordBtn!: PanelButton;
  private lamp!: RecordLamp;
  private status!: Phaser.GameObjects.Text;
  private keys: PanelButton[] = [];
  private pending = false;

  constructor(scene: Phaser.Scene) { super(scene, "voice-keys", "Voice Keys"); }

  protected buildContent(): void {
    this.mountPlate("panel-keys");
    this.recordBtn = new PanelButton(this.scene, "SING", () => {}, 0x7a6a25);
    this.recordBtn.container
      .on("pointerdown", () => EventBus.emit("tool-keys-record", true))
      .on("pointerup", () => EventBus.emit("tool-keys-record", false))
      .on("pointerout", () => EventBus.emit("tool-keys-record", false));
    this.lamp = new RecordLamp(this.scene, this.recordBtn);
    this.status = this.scene.add.text(0, 0, "", { fontFamily: FONT, fontSize: "10px", color: this.plateImg ? TEXT : INK, align: "center" }).setOrigin(0.5);
    this.keys = Array.from({ length: MELODY_ROWS }, (_, row) =>
      new PanelButton(this.scene, "", () => EventBus.emit("tool-keys-audition", row), 0x6a5520));
    this.add([this.recordBtn.container, this.status, ...this.keys.map((k) => k.container)]);
  }

  protected override onDone(): void {
    if (this.pending) EventBus.emit("tool-keys-send");
    EventBus.emit("tool-closed");
  }

  protected layoutContent(): void {
    const i = this.inner;
    const at = this.placePlate();
    const P = VoiceKeysToolPanel.PLATE;
    const rec = at ? at(P.record) : { x: i.x, y: i.y, w: i.w, h: i.h * 0.22 };
    const statusY = at ? at({ ...P.record, y0: P.statusY, y1: P.statusY }).y : i.y + i.h * 0.3;
    const keys = at ? at(P.keys) : { x: i.x, y: i.y + i.h * 0.38, w: i.w, h: i.h * 0.4 };

    this.recordBtn.place(rec, Math.max(11, rec.h * 0.22));
    this.lamp.place(rec);
    this.status.setPosition(i.x + i.w / 2, statusY).setFontSize(Math.max(9, i.h * 0.03));
    gridIn(keys, this.keys.length, 1, 0.012).forEach((b, idx) =>
      this.keys[idx]?.place(b, Math.max(9, b.w * 0.3)));
  }

  apply(model: ToolModel): void {
    const k = model.keys;
    this.recordBtn.setText(k.recording ? "STOP" : k.hasClip ? "SING AGAIN" : "SING");
    this.recordBtn.setLatched(k.recording);
    this.lamp.setOn(k.recording);
    this.status.setText(k.status);
    this.keys.forEach((key, idx) => {
      key.setVisible(k.hasClip);
      key.setText(k.keyLabels[idx] ?? "");
    });
    this.pending = k.hasClip && !k.onHome;
  }
}
