import Phaser from "phaser";
import { HILL_PEAK, liftSamples } from "../terrain-profile.ts";
import { measureContentBox, type ContentBox } from "../ui-sprites.ts";
import { TRACK_CAR_WHEEL_R as WHEEL_R } from "../track-car-sprites.ts";

/**
 * Real art, if any has been delivered. Vite resolves this at build time, so an
 * empty folder costs nothing and a dropped file needs no other edit anywhere.
 * `sky.png` -> texture key `trk-sky`.
 */
export const DROPPED_ART = import.meta.glob("../../assets/sprites/track3/*.png", {
  eager: true,
  query: "?url",
}) as Record<string, { default: string; contentBox?: ContentBox }>;

export function artKeyOf(path: string): string {
  const file = path.split("/").pop() ?? "";
  return `trk-${file.replace(/\.png$/i, "")}`;
}

export const DROPPED_CONTENT_BOXES = new Map<string, ContentBox>();
for (const [path, mod] of Object.entries(DROPPED_ART)) {
  if (mod.contentBox) DROPPED_CONTENT_BOXES.set(artKeyOf(path), mod.contentBox);
}

export function contentBoxOf(scene: Phaser.Scene, key: string): ContentBox {
  return DROPPED_CONTENT_BOXES.get(key) ?? measureContentBox(scene, key);
}

export const LOCO_W = 380;

/** Opaque parts of the 640px tunnel-mouth canvases that can conceal the cave <->
 *  daylight handoff. These are measured local-x insets, not timing values. */
export const TUNNEL_ENTRY_BACKDROP_INSET = 320;
export const TUNNEL_ENTRY_GROUND_INSET = 560;
export const TUNNEL_EXIT_SEAM_INSET = 80;

/** Rows of `tunnel-roof.png` used: the cap course + beam, and the hanging rock
 *  below the tall masonry band. Together with `tunnelTopY()` they keep the
 *  enclosure under the 640px mouth's mound (peak ~= 490 above the rail) and the
 *  rock tips where they were (200 above the rail, clear of the crew). */
export const TUNNEL_CAP = { sourceY: 20, height: 70 } as const;
export const TUNNEL_ROCK = { sourceY: 340, height: 180 } as const;

/** Reference width every terrain texture is drawn at before being stretched to
 *  its span. Height is NEVER scaled — the profile is normalized across the span
 *  in x but absolute in y, so stretching horizontally keeps picture and physics
 *  in agreement. */
export const TERRAIN_REF_W = 1280;

export const DEPTH = {
  sky: 0,
  hills: 1,
  trees: 2,
  ground: 3,
  mound: 3.5, // a hill: the train stands ON it
  shadow: 5,
  train: 6,
  foreground: 7,
  // A bridge means there is no ground and no grass here, so both its void and
  // its structure draw IN FRONT of the near fringe — otherwise the fringe (a
  // full-width strip that cannot have a hole punched in it) covers the whole
  // thing, which is exactly how the first pass shipped an invisible bridge.
  gap: 7.05,
  bridgeWater: 7.06,
  bridgePier: 7.07,
  deck: 7.1,
  tunnelBack: 5.5,
  tunnelFront: 7.25,
  rain: 7.5,
  playhead: 8,
  hud: 10,
} as const;

/**
 * The locomotive's wheels, as offsets from its centre in its own 380 px art.
 *
 * `loco.png` draws two frame arches — a big one under the cab, a small one
 * behind the cowcatcher — so a driver and a pilot wheel land in the holes.
 */
export const LOCO_WHEELS: readonly { dx: number; r: number }[] = [
  { dx: -112, r: 30 },
  { dx: 87, r: 19 },
];

/**
 * Greybox textures — what Track v3 runs on until the real art lands.
 *
 * `tex` early-returns when the key already exists, which IS the art-swap seam:
 * load a real texture under the same key in `preload` and the generator below
 * never runs. Nothing else refers to "greybox".
 */
export function makeGreyboxTextures(scene: Phaser.Scene, delivered: ReadonlySet<string>, foreH: number): void {
  const g = scene.make.graphics({ x: 0, y: 0 }, false);
  const tex = (key: string, w: number, h: number, draw: () => void): void => {
    // Real art wins — either already resident, or queued from the drop folder
    // this same frame (in which case the texture does not exist YET).
    if (delivered.has(key) || scene.textures.exists(key)) return;
    g.clear();
    draw();
    g.generateTexture(key, w, h);
  };

  tex("trk-sky", 512, 512, () => {
    g.fillStyle(0x87ceeb, 1).fillRect(0, 0, 512, 512);
    g.fillStyle(0xffffff, 0.85);
    g.fillEllipse(120, 120, 220, 80);
    g.fillEllipse(360, 210, 170, 60);
  });

  // Receding planes desaturate and lose contrast — atmospheric perspective is
  // what makes a STATIC frame read as deep. Parallax amplifies depth; it cannot
  // create it.
  tex("trk-hills", 640, 300, () => {
    g.fillStyle(0x9db8a0, 1);
    for (let i = 0; i < 5; i++) g.fillEllipse(i * 160, 250, 360, 300);
  });

  tex("trk-trees", 480, 320, () => {
    g.fillStyle(0x4f7a4a, 1);
    for (let i = 0; i < 6; i++) {
      const x = i * 80 + 40;
      g.fillTriangle(x - 34, 250, x + 34, 250, x, 90);
    }
    g.fillStyle(0x3d6b3a, 1).fillRect(0, 245, 480, 75);
  });

  tex("trk-ground", 320, 460, () => {
    g.fillStyle(0x6f9440, 1).fillRect(0, 0, 320, 460);
    g.fillStyle(0x8a7355, 1).fillRect(0, 22, 320, 60);
    g.fillStyle(0x5d4a36, 1);
    for (let i = 0; i < 8; i++) g.fillRect(i * 40 + 6, 26, 22, 52);
    g.fillStyle(0xb9b9c4, 1).fillRect(0, 24, 320, 8);
    g.fillStyle(0x5f8438, 1).fillRect(0, 96, 320, 364);
  });

  tex("trk-fringe", 360, foreH, () => {
    g.fillStyle(0x24421f, 1).fillRect(0, 70, 360, foreH - 70);
    g.fillStyle(0x2f5230, 1);
    for (let i = 0; i < 18; i++) {
      const x = i * 20 + 8;
      g.fillTriangle(x - 11, 78, x + 11, 78, x, 2);
    }
  });

  // THE MOUND IS DRAWN FROM THE PROFILE. Not an approximation of it — the same
  // samples the train's height is read from.
  tex("trk-mound", TERRAIN_REF_W, HILL_PEAK, () => {
    const samples = liftSamples(
      { kind: "hill", startBar: 0, endBar: 1 },
      TERRAIN_REF_W / 10,
    );
    const pts: Phaser.Math.Vector2[] = [new Phaser.Math.Vector2(0, HILL_PEAK)];
    samples.forEach((lift, i) => {
      const x = (i / (samples.length - 1)) * TERRAIN_REF_W;
      pts.push(new Phaser.Math.Vector2(x, HILL_PEAK - lift));
    });
    pts.push(new Phaser.Math.Vector2(TERRAIN_REF_W, HILL_PEAK));
    g.fillStyle(0x5f8438, 1).fillPoints(pts, true);
    g.lineStyle(7, 0x8a7355, 1).strokePoints(pts.slice(1, -1), false);
  });

  tex("trk-rain", 128, 128, () => {
    g.fillStyle(0xbcd8f0, 0.9);
    for (let i = 0; i < 7; i++) {
      const x = i * 18;
      for (const dy of [-128, 0]) {
        g.fillTriangle(x, dy, x + 4, dy, x - 14, dy + 128);
        g.fillTriangle(x + 4, dy, x - 10, dy + 128, x - 14, dy + 128);
      }
    }
  });

  tex("trk-gloom", 16, 256, () => {
    const ROWS = 32;
    for (let r = 0; r < ROWS; r++) {
      const v = (r + 0.5) / ROWS;
      g.fillStyle(0x24303f, 0.30 * (1 - v * 0.55));
      g.fillRect(0, (r * 256) / ROWS, 16, 256 / ROWS + 1);
    }
  });

  tex("trk-raincloud", 512, 256, () => {
    g.fillStyle(0x5c6472, 1);
    g.fillEllipse(150, 150, 240, 150);
    g.fillEllipse(300, 130, 280, 170);
    g.fillEllipse(420, 155, 200, 130);
    g.fillStyle(0x757f90, 1);
    g.fillEllipse(220, 110, 200, 110);
    g.fillEllipse(360, 100, 170, 95);
    g.fillStyle(0x434b58, 1).fillRect(40, 190, 440, 28);
  });

  tex("trk-splash", 40, 22, () => {
    g.fillStyle(0xd8ecff, 0.95);
    g.fillEllipse(20, 18, 34, 8);
    g.fillRect(6, 6, 4, 10);
    g.fillRect(30, 4, 4, 12);
    g.fillRect(18, 0, 4, 9);
  });

  tex("trk-smoke", 96, 96, () => {
    g.fillStyle(0xf2efe6, 1);
    g.fillCircle(48, 52, 30);
    g.fillCircle(28, 60, 20);
    g.fillCircle(68, 60, 18);
    g.fillCircle(44, 34, 20);
  });

  tex("trk-wheel", WHEEL_R * 2, WHEEL_R * 2, () => {
    g.fillStyle(0x2b2440, 1).fillCircle(WHEEL_R, WHEEL_R, WHEEL_R);
    g.fillStyle(0xb9b9c4, 1).fillCircle(WHEEL_R, WHEEL_R, WHEEL_R * 0.36);
    g.fillStyle(0xb9b9c4, 1).fillRect(WHEEL_R - 3, 4, 6, WHEEL_R * 0.8);
  });

  g.destroy();
}
