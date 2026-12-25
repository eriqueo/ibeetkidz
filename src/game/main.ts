// Phaser game bootstrap. Exactly ONE game exists per page and it is created by
// `game-host.ts`, which then swaps scenes in and out of it as the kid moves
// between spaces; this function is just the config, the shared house style for
// every space. It deliberately starts with no scenes — the SceneManager is
// driven entirely by `SceneSwitch`.
import Phaser from "phaser";
import { GAME_DESIGN_SIZE } from "./game-dimensions.ts";
import { avoidDuplicateImageUploads, configureDrawingBuffer } from "./rendering.ts";

export function startGame(parent: HTMLElement): Phaser.Game {
  return new Phaser.Game({
    type: Phaser.AUTO,
    parent,
    // The canvas is a backdrop the React UI overlays; let the page show through
    // any uncovered edge instead of painting a hard rectangle.
    transparent: true,
    // Nearest-neighbour scaling — the whole point is crisp 16-bit pixels, never
    // the browser's bilinear blur.
    //
    // This ALSO covers `roundPixels`, which an audit once flagged as missing
    // here: Phaser 4.2's Config sets `antialias`, `antialiasGL` false and
    // `roundPixels` true whenever `pixelArt` is true (verified in
    // phaser/src/core/Config.js). Writing `roundPixels: true` as well would
    // restate a derived fact and invite the two drifting apart — if the pixel
    // policy ever changes, it changes HERE, once.
    pixelArt: true,
    callbacks: { postBoot: (game) => {
      avoidDuplicateImageUploads(game);
      configureDrawingBuffer(game, () => window.devicePixelRatio);
    } },
    // Phaser hears one finger by default and ignores the rest, so a palm resting on
    // the tablet would deaden every control. Nine is every finger it can hear.
    input: { activePointers: 9 },
    scale: {
      // FIT a fixed 16:9 design resolution into the container, letterboxing and
      // centring so the whole scene stays on-screen (and fills mobile viewports
      // vertically). The scene lays everything out in this fixed 2560×1440 space;
      // The camera maps it to the display-density buffer; FIT handles CSS size.
      mode: Phaser.Scale.FIT,
      autoCenter: Phaser.Scale.CENTER_BOTH,
      parent,
      ...GAME_DESIGN_SIZE,
    },
    scene: [],
  });
}
