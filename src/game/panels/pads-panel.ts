// AR-071 Sound Pads console: full-screen riveted steel frame + painted drum/bell keycaps + recordings shelf.
import Phaser from "phaser";
import { EventBus } from "../EventBus.ts";
import { buildPlateFrame, PERCUSSION_FRAME } from "../plate-frame.ts";
import { LANE_GROUP_SPRITE } from "../livery-style.ts";
import {
  UI_ATLAS_KEY,
  UI_SPRITES,
  hasUiFrame,
  placeUiSprite,
  soundIconFrame,
  type UiSpriteDef,
} from "../ui-sprites.ts";
import {
  BaseToolPanel,
  FONT,
  FONT_ADVANCE_EM,
  FULL_TOOL_BACKDROP_ALPHA,
  FULL_TOOL_FRAME_SCALE,
  PANEL_EDGE,
  TEXT,
  fullToolBox,
  labelColorFor,
  type Box,
  type ToolModel,
} from "./panel-chrome.ts";

const PAD_COLS = 6;
const PADS_PER_SHELF = 12;

const PAD_SHELVES: readonly {
  group: "drum" | "tone" | "voice";
  title: string;
  sprite: string;
  empty: string;
}[] = [
  { group: "drum", title: "DRUMS", sprite: LANE_GROUP_SPRITE.drum, empty: "" },
  { group: "tone", title: "NOTES", sprite: LANE_GROUP_SPRITE.tone, empty: "" },
  { group: "voice", title: "YOUR SOUNDS", sprite: LANE_GROUP_SPRITE.voice, empty: "Record one with the mic or the magic pad!" },
];

const PAD_GOLD = 0xffd166;
const PAD_CONSOLE_SLATE = 0x211e24;
const SHELF_BAR_BG = 0x2e2620;
const SHELF_BRASS = 0xc99a4b;
const SHELF_LABEL_COLOR = "#ffe9b0";

/** One sound pad on the console: tinted `pad-key` sprite with painted art or crisp numeral badge. */
export class PadKey {
  readonly container: Phaser.GameObjects.Container;
  private readonly socket: Phaser.GameObjects.Graphics;
  private readonly face: Phaser.GameObjects.Image | null = null;
  private readonly faceDef: UiSpriteDef | null = null;
  private readonly icon: Phaser.GameObjects.Image | null = null;
  private readonly badgeText: Phaser.GameObjects.Text;
  private readonly caption: Phaser.GameObjects.Text;
  private readonly latchOverlay: Phaser.GameObjects.Graphics;
  private readonly tick: Phaser.GameObjects.Text;
  private readonly hit: Phaser.GameObjects.Rectangle;
  private box: Box = { x: 0, y: 0, w: 0, h: 0 };
  private faceSize = 0;
  private inCar = false;
  private pressing = false;

  constructor(
    scene: Phaser.Scene,
    private readonly fill: number,
    iconFrame: string | null,
    badge: string,
    label: string,
    onPress: () => void,
  ) {
    this.socket = scene.add.graphics();
    const kids: Phaser.GameObjects.GameObject[] = [this.socket];

    const faceDef = UI_SPRITES["pad-key"];
    if (faceDef && hasUiFrame(scene, faceDef.base)) {
      this.faceDef = faceDef;
      this.face = scene.add.image(0, 0, UI_ATLAS_KEY, faceDef.base).setOrigin(0.5).setTint(fill);
      kids.push(this.face);
    }

    if (hasUiFrame(scene, iconFrame)) {
      this.icon = scene.add.image(0, 0, UI_ATLAS_KEY, iconFrame!).setOrigin(0.5);
      kids.push(this.icon);
    }

    // Crisp numeral badge in the upper keycap when the pad is a recording (no icon sprite).
    this.badgeText = scene.add
      .text(0, 0, this.icon ? "" : badge, { fontFamily: FONT, fontSize: "20px", color: "#f6efdc", align: "center" })
      .setOrigin(0.5)
      .setStroke("#1a1210", 5);
    kids.push(this.badgeText);

    const captionColor = this.face ? TEXT : labelColorFor(fill);
    this.caption = scene.add
      .text(0, 0, label, { fontFamily: FONT, fontSize: "10px", color: captionColor, align: "center" })
      .setOrigin(0.5);
    if (this.face) this.caption.setStroke("#1a1210", 4);
    kids.push(this.caption);

    this.latchOverlay = scene.add.graphics();
    kids.push(this.latchOverlay);

    this.tick = scene.add
      .text(0, 0, "✓", { fontFamily: FONT, fontSize: "12px", color: "#2b2440" })
      .setOrigin(0.5)
      .setVisible(false);
    kids.push(this.tick);

    this.hit = scene.add.rectangle(0, 0, 10, 10, 0xffffff, 0).setInteractive({ useHandCursor: true });
    kids.push(this.hit);

    this.hit.on("pointerdown", () => {
      this.pressing = true;
      this.container.setScale(0.95);
      this.syncFaceFrame();
      onPress();
    });
    const release = (): void => {
      if (!this.pressing) return;
      this.pressing = false;
      this.container.setScale(1);
      this.syncFaceFrame();
    };
    this.hit.on("pointerup", release);
    this.hit.on("pointerout", release);

    this.container = scene.add.container(0, 0, kids);
  }

  setName(name: string): this {
    this.hit.setName(name);
    return this;
  }

  setInCar(v: boolean): void {
    if (v === this.inCar) return;
    this.inCar = v;
    this.redraw();
  }

  private syncFaceFrame(): void {
    if (!this.face || !this.faceDef) return;
    const seated = this.faceDef.states["seated"] ?? this.faceDef.base;
    this.face.setFrame(this.pressing || this.inCar ? seated : this.faceDef.base);
  }

  place(b: Box): void {
    this.box = b;
    this.container.setPosition(b.x + b.w / 2, b.y + b.h / 2);
    if (this.face && this.faceDef) {
      placeUiSprite(this.face, this.faceDef, { x: 0, y: 0, width: b.w, height: b.h });
    }
    const faceW = this.face ? this.face.displayWidth * 0.88 : b.w * 0.92;
    const faceH = this.face ? this.face.displayHeight * 0.88 : b.h * 0.92;
    this.faceSize = Math.min(faceW, faceH);

    if (this.icon) {
      const d = this.faceSize * 0.56;
      this.icon.setDisplaySize(d, d);
    }
    this.badgeText.setFontSize(Math.max(14, Math.round(this.faceSize * 0.34)));

    const maxCapW = faceW - 10;
    const lines = this.caption.text.split("\n");
    const longestWord = Math.max(1, ...lines.map((l) => l.length));
    const capFit = Math.min(
      faceH * 0.16,
      maxCapW / (Math.max(longestWord, 5) * FONT_ADVANCE_EM),
      18,
    );
    this.caption
      .setFontSize(Math.max(8, Math.floor(capFit)))
      .setWordWrapWidth(maxCapW);
    this.tick.setFontSize(Math.max(10, Math.round(this.faceSize * 0.2)));
    this.hit.setSize(b.w, b.h);
    this.redraw();
  }

  private redraw(): void {
    const { w, h } = this.box;
    if (w <= 0) return;
    this.syncFaceFrame();

    const g = this.socket.clear();
    const lg = this.latchOverlay.clear();
    const faceW = this.face ? this.face.displayWidth * 0.88 : w;
    const faceH = this.face ? this.face.displayHeight * 0.88 : h;

    if (this.face) {
      const sx = -faceW / 2 - 4;
      const sy = -faceH / 2 - 4;
      const sw = faceW + 8;
      const sh = faceH + 8;
      g.fillStyle(0x141016, 0.72).fillRoundedRect(sx, sy, sw, sh, 12);
      g.lineStyle(2, 0x3b313a, 0.9).strokeRoundedRect(sx, sy, sw, sh, 12);
    } else {
      const rad = Math.min(h * 0.24, 14);
      const drop = Math.max(3, Math.round(h * 0.09));
      const fx = this.inCar ? -w / 2 + drop : -w / 2;
      const fy = this.inCar ? -h / 2 + drop : -h / 2;
      const fw = this.inCar ? w - drop : w;
      const fh = this.inCar ? h - drop : h;
      g.fillStyle(PANEL_EDGE, 0.55).fillRoundedRect(this.inCar ? -w / 2 : -w / 2 + drop, this.inCar ? -h / 2 : -h / 2 + drop, w, h, rad);
      g.fillStyle(this.fill, 1).fillRoundedRect(fx, fy, fw, fh, rad);
      g.lineStyle(Math.max(2, h * 0.045), PANEL_EDGE, 1).strokeRoundedRect(fx, fy, fw, fh, rad);
    }

    if (this.inCar) {
      const ringW = faceW + 4;
      const ringH = faceH + 4;
      lg.lineStyle(Math.max(3, faceH * 0.055), PAD_GOLD, 1).strokeRoundedRect(-ringW / 2, -ringH / 2, ringW, ringH, 10);
      const bs = Math.max(18, faceH * 0.28);
      const bx = ringW / 2 - bs * 0.92;
      const by = -ringH / 2 - bs * 0.08;
      lg.fillStyle(PAD_GOLD, 1).fillRoundedRect(bx, by, bs, bs, bs * 0.3);
      lg.lineStyle(2, PANEL_EDGE, 1).strokeRoundedRect(bx, by, bs, bs, bs * 0.3);
      this.tick.setVisible(true).setPosition(bx + bs * 0.5, by + bs * 0.5);
    } else {
      this.tick.setVisible(false);
    }

    const shift = this.face || !this.inCar ? 0 : Math.max(1.5, h * 0.045);
    this.icon?.setPosition(shift, -faceH * 0.14 + shift);
    this.badgeText.setPosition(shift, -faceH * 0.14 + shift);
    this.caption.setPosition(shift, faceH * 0.29 + shift);
  }

  destroy(): void { this.container.destroy(); }
}

// ── Sound Pads ────────────────────────────────────────────────────────────────
export class PadsToolPanel extends BaseToolPanel {
  private pads: { id: string; group: string; key: PadKey }[] = [];
  private shelves: {
    group: string;
    bar: Phaser.GameObjects.Graphics;
    icon: Phaser.GameObjects.Image;
    title: Phaser.GameObjects.Text;
    empty: Phaser.GameObjects.Text;
  }[] = [];
  private footer!: Phaser.GameObjects.Text;
  private plateFrame: Phaser.GameObjects.GameObject[] = [];
  private machineBox: Box = { x: 0, y: 0, w: 0, h: 0 };
  private signature = "";

  constructor(scene: Phaser.Scene) {
    super(scene, "sound-pads", "Sound Pads");
  }

  protected override shellBodyBounds(): Box {
    return this.machineBox;
  }

  protected buildContent(): void {
    this.frame.setVisible(false);
    this.shadow.setVisible(false);
    this.backdrop.setFillStyle(0x000000, FULL_TOOL_BACKDROP_ALPHA);
    this.shelves = PAD_SHELVES.map((s) => {
      const bar = this.scene.add.graphics();
      const def = UI_SPRITES[s.sprite]!;
      const icon = this.scene.add.image(0, 0, UI_ATLAS_KEY, def.base);
      const title = this.scene.add
        .text(0, 0, s.title, { fontFamily: FONT, fontSize: "12px", color: SHELF_LABEL_COLOR })
        .setOrigin(0, 0.5)
        .setStroke("#141016", 4);
      const empty = this.scene.add
        .text(0, 0, s.empty, { fontFamily: FONT, fontSize: "10px", color: "#c8bca8", align: "center" })
        .setOrigin(0.5)
        .setVisible(false);
      this.add([bar, icon, title, empty]);
      return { group: s.group, bar, icon, title, empty };
    });
    this.footer = this.scene.add
      .text(0, 0, "", { fontFamily: FONT, fontSize: "10px", color: SHELF_LABEL_COLOR, align: "center" })
      .setOrigin(0.5)
      .setStroke("#141016", 4);
    this.add(this.footer);
  }

  protected layoutContent(): void {
    if (this.shelves.length === 0) return;
    const { width: sw, height: sh } = this.scene.scale.gameSize;
    this.machineBox = fullToolBox(sw, sh);
    this.plateFrame.forEach((o) => o.destroy());
    const built = buildPlateFrame(
      this.scene,
      { ...PERCUSSION_FRAME, fill: PAD_CONSOLE_SLATE },
      this.machineBox,
      FULL_TOOL_FRAME_SCALE,
    );
    this.plateFrame = built.objects;
    this.addAt(this.plateFrame, 1);

    const field = built.inner;
    const padX = Math.max(16, field.w * 0.015);
    const padY = Math.max(10, field.h * 0.012);
    const i: Box = {
      x: field.x + padX,
      y: field.y + padY,
      w: field.w - padX * 2,
      h: field.h - padY * 2,
    };

    const footerH = Math.max(36, i.h * 0.058);
    this.footer
      .setPosition(i.x + i.w / 2, i.y + i.h - footerH * 0.42)
      .setFontSize(Math.max(10, Math.round(footerH * 0.34)));

    const body = i.h - footerH;
    const headerH = Math.max(48, body * 0.068);
    const shelfGap = Math.max(8, body * 0.012);
    const gap = Math.max(10, Math.min(18, i.w * 0.01));
    const cw = (i.w - gap * (PAD_COLS - 1)) / PAD_COLS;

    const rowsFor = (group: string): number => {
      const n = this.pads.filter((p) => p.group === group).length;
      return n === 0 ? 1 : Math.ceil(n / PAD_COLS);
    };
    const totalRows = PAD_SHELVES.reduce((a, s) => a + rowsFor(s.group), 0);
    const headerPad = gap * 0.55;
    const avail = body - (headerH + headerPad) * PAD_SHELVES.length - gap * totalRows - shelfGap * (PAD_SHELVES.length - 1);
    const rowH = avail / Math.max(1, totalRows);
    const padW = Math.min(cw, rowH * 1.18);
    const rowW = padW * PAD_COLS + gap * (PAD_COLS - 1);
    const x0 = i.x + (i.w - rowW) / 2;

    let y = i.y;
    for (let idx = 0; idx < this.shelves.length; idx++) {
      const shelf = this.shelves[idx]!;
      shelf.bar
        .clear()
        .fillStyle(SHELF_BAR_BG, 0.96)
        .fillRoundedRect(x0, y, rowW, headerH, 8)
        .lineStyle(2, SHELF_BRASS, 0.85)
        .strokeRoundedRect(x0, y, rowW, headerH, 8);
      const iconDef = UI_SPRITES[PAD_SHELVES.find((s) => s.group === shelf.group)!.sprite]!;
      const iconW = headerH * 0.82;
      placeUiSprite(shelf.icon, iconDef, {
        x: x0 + 12 + iconW / 2,
        y: y + headerH / 2,
        width: iconW,
        height: headerH * 0.86,
      });
      shelf.title
        .setPosition(x0 + 22 + iconW, y + headerH / 2)
        .setFontSize(Math.max(11, Math.round(headerH * 0.36)));
      y += headerH + headerPad;

      const mine = this.pads.filter((p) => p.group === shelf.group);
      const rows = rowsFor(shelf.group);
      if (mine.length === 0) {
        shelf.empty.setVisible(true).setPosition(i.x + i.w / 2, y + rowH / 2).setFontSize(Math.max(9, rowH * 0.14));
      } else {
        shelf.empty.setVisible(false);
        mine.forEach(({ key }, k) => {
          const c = k % PAD_COLS, r = Math.floor(k / PAD_COLS);
          key.place({ x: x0 + c * (padW + gap), y: y + r * (rowH + gap), w: padW, h: rowH });
        });
      }
      y += rows * (rowH + gap) + (idx < this.shelves.length - 1 ? shelfGap : 0);
    }
  }

  apply(model: ToolModel): void {
    const shown = PAD_SHELVES.flatMap((s) => {
      const mine = model.pads.filter((p) => p.group === s.group);
      return mine.length > PADS_PER_SHELF ? mine.slice(-PADS_PER_SHELF) : mine;
    });
    const sig = shown.map((p) => p.id).join("|");
    if (sig !== this.signature) {
      this.signature = sig;
      this.pads.forEach(({ key }) => key.destroy());
      this.pads = shown.map((p) => {
        const iconFrame = p.id.startsWith("builtin:")
          ? soundIconFrame(p.id.slice("builtin:".length))
          : null;
        const key = new PadKey(
          this.scene,
          Phaser.Display.Color.HexStringToColor(p.color).color,
          iconFrame,
          p.badge,
          p.label,
          () => EventBus.emit("tool-pads-play", p.id),
        );
        key.setName(`workshop-sound:${p.id}`);
        this.add(key.container);
        return { id: p.id, group: p.group, key };
      });
      this.layoutContent();
    }
    shown.forEach((p, k) => this.pads[k]?.key.setInCar(p.inCar));
    this.footer.setText(
      model.padsFull
        ? "CAR IS FULL — TAKE ONE OUT TO ADD MORE"
        : "TAP A SOUND TO PUT IT IN YOUR CAR",
    );
  }
}
