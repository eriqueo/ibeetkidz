// Percussion step sequencer panel (Drums): edits the car's real drum lanes cleanly without system emoji.
import Phaser from "phaser";
import { EventBus } from "../EventBus.ts";
import { MIN_TOUCH_PX } from "../game-dimensions.ts";
import { buildPlateFrame, PERCUSSION_FRAME } from "../plate-frame.ts";
import { LANE_GROUP_SPRITE } from "../livery-style.ts";
import { UI_ATLAS_KEY, hasUiFrame, soundIconFrame } from "../ui-sprites.ts";
import { OFFERED_DRUMS } from "../../core/sound-catalog.ts";
import { MAX_LAYERS, STEP_COUNT } from "../../core/types.ts";
import {
  BaseToolPanel,
  FONT,
  FULL_TOOL_BACKDROP_ALPHA,
  FULL_TOOL_FRAME_SCALE,
  PanelButton,
  fullToolBox,
  type Box,
  type ToolModel,
} from "./panel-chrome.ts";

const DRUM_CAPTION_COLS = Math.max(...OFFERED_DRUMS.map((d) => d.label.length));

function drawSpeakerGlyph(g: Phaser.GameObjects.Graphics, size: number, muted: boolean): void {
  g.clear();
  if (!(size > 0)) return;
  const hs = size * 0.48;
  // Speaker box + flared cone on left/center.
  g.fillStyle(0x1a1210, 0.9);
  g.fillRect(-hs * 0.85, -hs * 0.34, hs * 0.42, hs * 0.68);
  g.fillStyle(0xffe9b0, 1);
  g.fillRect(-hs * 0.8, -hs * 0.28, hs * 0.34, hs * 0.56);
  g.fillTriangle(-hs * 0.46, -hs * 0.28, hs * 0.14, -hs * 0.66, hs * 0.14, hs * 0.66);
  g.fillTriangle(-hs * 0.46, -hs * 0.28, -hs * 0.46, hs * 0.28, hs * 0.14, hs * 0.66);
  g.lineStyle(Math.max(2, size * 0.09), 0xffe9b0, 1);
  if (muted) {
    g.lineStyle(Math.max(3, size * 0.14), 0x1a1210, 0.95);
    g.lineBetween(-hs * 0.72, -hs * 0.72, hs * 0.78, hs * 0.78);
    g.lineStyle(Math.max(2, size * 0.09), 0xff5d8f, 1);
    g.lineBetween(-hs * 0.72, -hs * 0.72, hs * 0.78, hs * 0.78);
  } else {
    g.beginPath();
    g.arc(hs * 0.1, 0, hs * 0.44, -Math.PI * 0.36, Math.PI * 0.36);
    g.strokePath();
    g.beginPath();
    g.arc(hs * 0.1, 0, hs * 0.72, -Math.PI * 0.38, Math.PI * 0.38);
    g.strokePath();
  }
}

export class PercussionToolPanel extends BaseToolPanel {
  private static readonly CELL_OFF = 0xf6efdc;
  private static readonly CELL_OFF_ALPHA = 0.1;
  private rows: {
    id: string;
    label: Phaser.GameObjects.Text;
    icon: Phaser.GameObjects.Image | null;
    mute: PanelButton;
    muteGfx: Phaser.GameObjects.Graphics;
    muteSize: number;
    del: PanelButton;
    cells: Phaser.GameObjects.Rectangle[];
    on: boolean[];
    muted: boolean;
    color: number;
  }[] = [];
  private rowKey = "";
  private addButtons: PanelButton[] = [];
  private hint!: Phaser.GameObjects.Text;
  /** The finger painting steps, and whether it is turning them on or off. */
  private paint: { readonly finger: Phaser.Input.Pointer; readonly to: boolean } | null = null;

  constructor(scene: Phaser.Scene) { super(scene, "beat-grid", "Drums"); }

  protected buildContent(): void {
    this.frame.setVisible(false);
    this.shadow.setVisible(false);
    this.backdrop.setFillStyle(0x000000, FULL_TOOL_BACKDROP_ALPHA);
    this.hint = this.scene.add
      .text(0, 0, "TAP A DRUM BELOW TO ADD IT", { fontFamily: FONT, fontSize: "12px", color: "#e8dcc8" })
      .setOrigin(0.5);
    this.add(this.hint);
    this.addButtons = OFFERED_DRUMS.map((drum) => {
      const btn = new PanelButton(
        this.scene,
        drum.label,
        () => EventBus.emit("workshop-instrument-added", "drum", drum.assetId),
        Phaser.Display.Color.HexStringToColor(drum.color).color,
        { face: "pad-key", tintFace: true, icon: soundIconFrame(drum.assetId), caption: drum.label, captionCols: DRUM_CAPTION_COLS },
      );
      this.add(btn.container);
      return btn;
    });
    this.scene.input.on("pointerup", (p: Phaser.Input.Pointer) => {
      if (p === this.paint?.finger) this.paint = null;
    });
  }

  private rebuildRows(model: ToolModel): void {
    this.rows.forEach((r) => {
      r.label.destroy();
      r.icon?.destroy();
      r.muteGfx.destroy();
      r.mute.container.destroy();
      r.del.container.destroy();
      r.cells.forEach((c) => c.destroy());
    });
    this.rows = model.percussion.rows.map((row) => {
      const color = Phaser.Display.Color.HexStringToColor(row.color).color;
      const fallbackFrame = hasUiFrame(this.scene, LANE_GROUP_SPRITE.voice) ? LANE_GROUP_SPRITE.voice : null;
      const iconFrame = hasUiFrame(this.scene, row.icon) ? row.icon : fallbackFrame;
      const icon = iconFrame ? this.scene.add.image(0, 0, UI_ATLAS_KEY, iconFrame).setOrigin(0.5) : null;
      if (icon) this.add(icon);
      const label = this.scene.add
        .text(0, 0, icon ? "" : "REC", { fontFamily: FONT, fontSize: "12px", color: "#ffe9b0" })
        .setOrigin(0.5);
      const mute = new PanelButton(
        this.scene,
        "",
        () => EventBus.emit("workshop-layer-muted", row.id),
        0x3a3350,
        { face: "pad-key", tintFace: true },
      );
      const muteGfx = this.scene.add.graphics();
      mute.container.add(muteGfx);
      const del = new PanelButton(
        this.scene,
        "✕",
        () => EventBus.emit("workshop-layer-delete", row.id),
        0x7a2540,
        { face: "pad-key", tintFace: true },
      );
      mute.container.setName(`workshop-tool:beat-grid:mute:${row.id}`);
      del.container.setName(`workshop-tool:beat-grid:delete:${row.id}`);
      this.add([label, mute.container, del.container]);
      const cells: Phaser.GameObjects.Rectangle[] = [];
      const on: boolean[] = [];
      const view = { id: row.id, label, icon, mute, muteGfx, muteSize: 24, del, cells, on, muted: row.muted, color };
      for (let s = 0; s < STEP_COUNT; s++) {
        const cell = this.scene.add
          .rectangle(0, 0, 10, 10, PercussionToolPanel.CELL_OFF, PercussionToolPanel.CELL_OFF_ALPHA)
          .setStrokeStyle(1, PercussionToolPanel.CELL_OFF, 0.35)
          .setInteractive({ useHandCursor: true });
        const step = s;
        const paint = (to: boolean): void => {
          if (view.on[step] === to) return;
          view.on[step] = to;
          cell.setFillStyle(
            to ? view.color : PercussionToolPanel.CELL_OFF,
            to ? 1 : PercussionToolPanel.CELL_OFF_ALPHA,
          );
          EventBus.emit("workshop-cell-toggled", { layerId: view.id, stepIndex: step, on: to });
        };
        cell.on("pointerdown", (finger: Phaser.Input.Pointer) => {
          const to = !view.on[step];
          this.paint = { finger, to };
          paint(to);
        });
        cell.on("pointerover", (finger: Phaser.Input.Pointer) => {
          if (finger === this.paint?.finger) paint(this.paint.to);
        });
        this.add(cell);
        cells.push(cell);
        on.push(false);
      }
      return view;
    });
    this.layoutContent();
  }

  private plateFrame: Phaser.GameObjects.GameObject[] = [];
  private machineBox: Box = { x: 0, y: 0, w: 0, h: 0 };

  protected override shellBodyBounds(): Box {
    return this.machineBox;
  }

  protected layoutContent(): void {
    const { width: sw, height: sh } = this.scene.scale.gameSize;
    this.machineBox = fullToolBox(sw, sh);
    this.plateFrame.forEach((o) => o.destroy());
    const built = buildPlateFrame(this.scene, PERCUSSION_FRAME, this.machineBox, FULL_TOOL_FRAME_SCALE);
    this.plateFrame = built.objects;
    this.addAt(this.plateFrame, 1);
    const field = built.inner;

    const gap = Math.max(10, field.w * 0.006);
    const shelfH = Math.max(MIN_TOUCH_PX, field.h * 0.15);
    const grid = { x: field.x + gap, y: field.y + gap, w: field.w - gap * 2, h: field.h - shelfH - gap * 3 };
    const shelf = { x: field.x + gap, y: grid.y + grid.h + gap, w: grid.w, h: shelfH };

    const rowH = grid.h / MAX_LAYERS;
    const keyW = Math.max(MIN_TOUCH_PX, grid.w * 0.05);
    const headW = keyW * 3 + gap * 2;
    const cellW = (grid.w - headW - gap) / STEP_COUNT;
    const pad = Math.min(cellW, rowH) * 0.12;
    const keyH = Math.min(rowH - pad, keyW);
    this.rows.forEach((row, r) => {
      const cy = grid.y + (r + 0.5) * rowH;
      row.del.place({ x: grid.x, y: cy - keyH / 2, w: keyW, h: keyH }, Math.round(keyH * 0.4));
      row.label.setPosition(grid.x + keyW * 1.5 + gap, cy).setFontSize(Math.max(10, rowH * 0.22));
      const iconD = Math.min(rowH * 0.7, keyW);
      row.icon?.setDisplaySize(iconD, iconD).setPosition(grid.x + keyW * 1.5 + gap, cy);
      row.mute.place({ x: grid.x + (keyW + gap) * 2, y: cy - keyH / 2, w: keyW, h: keyH }, Math.round(keyH * 0.4));
      row.muteSize = Math.min(row.mute.faceSpan.w, row.mute.faceSpan.h) * 0.56;
      drawSpeakerGlyph(row.muteGfx, row.muteSize, row.muted);
      row.cells.forEach((cell, s) => {
        cell.setPosition(grid.x + headW + gap + (s + 0.5) * cellW, cy);
        cell.setSize(Math.max(2, cellW - pad), Math.max(2, rowH - pad));
        (cell.input?.hitArea as Phaser.Geom.Rectangle | undefined)?.setTo(-pad / 2, -pad / 2, cellW, rowH);
      });
    });
    const shelfKey = Math.min(shelf.h, MIN_TOUCH_PX * 1.25);
    const pitch = shelfKey * 1.25;
    const rowW = pitch * this.addButtons.length;
    this.addButtons.forEach((btn, k) => {
      btn.setMinHit(pitch);
      btn.place({
        x: shelf.x + (shelf.w - rowW) / 2 + k * pitch + (pitch - shelfKey) / 2,
        y: shelf.y + (shelf.h - shelfKey) / 2,
        w: shelfKey,
        h: shelfKey,
      }, Math.max(12, shelfKey * 0.3));
    });
    this.hint.setPosition(grid.x + grid.w / 2, grid.y + grid.h * 0.5).setFontSize(Math.max(14, grid.h * 0.04));
  }

  apply(model: ToolModel): void {
    const key = model.percussion.rows.map((r) => r.id).join("|");
    if (key !== this.rowKey) {
      this.rowKey = key;
      this.rebuildRows(model);
    }
    this.hint.setVisible(model.percussion.rows.length === 0);
    model.percussion.rows.forEach((row, r) => {
      const view = this.rows[r];
      if (!view) return;
      if (row.muted !== view.muted) {
        view.muted = row.muted;
        drawSpeakerGlyph(view.muteGfx, view.muteSize, row.muted);
      }
      view.mute.setLatched(row.muted);
      const rowAlpha = row.muted ? 0.35 : 1;
      for (let s = 0; s < STEP_COUNT; s++) {
        const isOn = row.cells[s] ?? false;
        if (isOn !== view.on[s]) {
          view.on[s] = isOn;
          view.cells[s]?.setFillStyle(
            isOn ? view.color : PercussionToolPanel.CELL_OFF,
            isOn ? 1 : PercussionToolPanel.CELL_OFF_ALPHA,
          );
        }
        view.cells[s]?.setAlpha(rowAlpha);
      }
    });
    const canAdd = model.percussion.canAdd;
    this.addButtons.forEach((b) => b.setEnabled(canAdd));
  }
}
