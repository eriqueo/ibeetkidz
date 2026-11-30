// The "CAR n — WHAT NEXT?" pop-up a Track car tap opens (EDIT CAR / TARP CAR /
// CLOSE), styled in the riveted brass & parchment card language with painted
// UI atlas faces while keeping the exact `track-car-action:*` test handles.
import Phaser from "phaser";
import { GAME_DESIGN_SIZE, MIN_TOUCH_PX } from "./game-dimensions.ts";
import { FONT, INK, PANEL_BG, PANEL_EDGE } from "./tool-panels.ts";
import { TRACK_CAR_ACTION_LAYOUT, carChooserLayout } from "./track-car-actions.ts";
import { UI_ATLAS_KEY, UI_SPRITES, hasUiFrame, placeUiSprite, type UiSpriteDef } from "./ui-sprites.ts";
import { bindRelease } from "./chip-key.ts";

export interface CarChooserChoice {
  /** Scene-graph name, the e2e handle (`track-car-action:tarp`, …). */
  readonly objectName: string;
  readonly label: string;
  readonly choose: () => void;
}

const BRASS = 0xc6922c;

function choiceSprite(choice: CarChooserChoice): { def: UiSpriteDef | undefined; frame: string | undefined; showCaption: boolean } {
  if (choice.objectName.endsWith(":edit")) {
    const def = UI_SPRITES["btn-yard-edit"];
    return { def, frame: def?.base, showCaption: false };
  }
  if (choice.objectName.endsWith(":tarp")) {
    const def = UI_SPRITES["btn-track-tarp"];
    const seated = choice.label.toUpperCase().includes("UNCOVER");
    const frame = seated ? (def?.states["seated"] ?? def?.base) : def?.base;
    return { def, frame, showCaption: seated };
  }
  if (choice.objectName.endsWith(":close")) {
    const def = UI_SPRITES["btn-panel-close"];
    return { def, frame: def?.base, showCaption: true };
  }
  return { def: undefined, frame: undefined, showCaption: true };
}

/**
 * Open the pop-up over a dimmed world. Tapping the dim is the forgiving way
 * out. Every choice closes the pop-up before it acts. Returns the close function.
 */
export function openCarChooser(
  scene: Phaser.Scene,
  title: string,
  choices: readonly CarChooserChoice[],
  depth: number,
): () => void {
  const W = GAME_DESIGN_SIZE.width;
  const H = GAME_DESIGN_SIZE.height;
  const L = TRACK_CAR_ACTION_LAYOUT;
  const { panelX, panelWidth, slots } = carChooserLayout(choices.length, W);
  const panelHeight = L.panelHeight + 90;
  const panelY = L.panelY - 45;
  const drop = 12;
  const root = scene.add.container(0, 0).setDepth(depth);
  let open = true;
  const close = (): void => {
    if (!open) return;
    open = false;
    root.destroy(true);
  };
  const backdrop = scene.add
    .rectangle(0, 0, W, H, 0x000000, 0.56)
    .setOrigin(0)
    .setInteractive()
    .setData("focusBackdrop", true)
    .setData("focusBack", close);
  // Armed: only a press that STARTED on the dim closes it.
  bindRelease(backdrop, close);

  const shadow = scene.add
    .rectangle(panelX + drop, panelY + drop, panelWidth, panelHeight, PANEL_EDGE, 0.6)
    .setOrigin(0);
  const frame = scene.add
    .rectangle(panelX, panelY, panelWidth, panelHeight, PANEL_BG, 1)
    .setStrokeStyle(6, PANEL_EDGE)
    .setOrigin(0);
  const trim = scene.add.graphics();
  const inset = 12;
  trim
    .lineStyle(5, BRASS, 1)
    .strokeRect(panelX + inset, panelY + inset, panelWidth - inset * 2, panelHeight - inset * 2);
  for (const [rx, ry] of [
    [panelX + 24, panelY + 24],
    [panelX + panelWidth - 24, panelY + 24],
    [panelX + 24, panelY + panelHeight - 24],
    [panelX + panelWidth - 24, panelY + panelHeight - 24],
  ]) {
    trim.fillStyle(PANEL_EDGE, 1).fillCircle(rx!, ry!, 7);
    trim.fillStyle(0xe2b13c, 1).fillCircle(rx!, ry!, 5);
  }
  const heading = scene.add
    .text(W / 2, panelY + 62, title, { fontFamily: FONT, color: INK, align: "center" })
    .setOrigin(0.5)
    .setFontSize(28);
  root.add([backdrop, shadow, frame, trim, heading]);

  choices.forEach((choice, i) => {
    const slot = slots[i]!;
    const { def, frame: frameName, showCaption } = choiceSprite(choice);
    const cellCy = slot.y + 8;
    const cellW = Math.max(slot.width, MIN_TOUCH_PX);
    const cellH = Math.max(195, MIN_TOUCH_PX);

    const card = scene.add.container(slot.x, cellCy);
    const hit = scene.add
      .rectangle(0, 0, cellW, cellH, 0xffffff, 0.001)
      .setName(choice.objectName)
      .setInteractive({ useHandCursor: true });

    let img: Phaser.GameObjects.Image | null = null;
    if (def && frameName && hasUiFrame(scene, frameName)) {
      img = scene.add.image(0, 0, UI_ATLAS_KEY, frameName).setOrigin(0.5);
      const artH = showCaption ? cellH * 0.62 : cellH * 0.80;
      placeUiSprite(img, def, { x: 0, y: showCaption ? -cellH * 0.08 : 0, width: cellW * 0.85, height: artH });
      card.add(img);
    } else {
      const box = scene.add
        .rectangle(0, 0, slot.width, slot.height, 0x2b2440, 1)
        .setStrokeStyle(4, BRASS);
      card.add(box);
    }

    if (showCaption || !img) {
      const lbl = scene.add
        .text(0, img ? cellH * 0.36 : 0, choice.label, {
          fontFamily: FONT,
          color: img ? INK : "#ffe9b0",
          align: "center",
        })
        .setOrigin(0.5)
        .setFontSize(img ? 16 : 22);
      card.add(lbl);
    }
    card.add(hit);
    bindRelease(
      hit,
      () => {
        close();
        choice.choose();
      },
      (pressed) => {
        card.setScale(pressed ? 0.95 : 1);
        if (img && def && frameName) {
          const next = pressed ? (def.states["pressed"] ?? frameName) : frameName;
          if (hasUiFrame(scene, next)) img.setFrame(next);
        }
      },
    );
    root.add(card);
  });
  scene.events.once(Phaser.Scenes.Events.SHUTDOWN, close);
  return close;
}
