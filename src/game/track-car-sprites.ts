// Shared side-view Track/Yard car sprite loader and visual builder.
//
// Keeps car body proportions, wheel placement, livery tinting, tarp overlays,
// and joyful behind-the-rim crew geometry identical between the Yard and Track.
import Phaser from "phaser";
import type { CarType } from "../core/types.ts";
import { asLiveryCoat, setLiveryColor } from "./car-tint.ts";
import { colorFor } from "./livery-style.ts";
import { CAR_BODY_RAIL_TOP, CAR_CREW_GEOMETRY, crewLayout } from "./track-car-art.ts";
import { UI_ATLAS_KEY, UI_SPRITES } from "./ui-sprites.ts";

export const TRACK_CAR_W = 300;
export const TRACK_CAR_WHEEL_AT = 73 / TRACK_CAR_W;
export const TRACK_CAR_WHEEL_R = 30;
export const TRACK_CAR_NAMEPLATE = { cy: -108, fontPx: 30 } as const;

export const TRACK_CAR_BODY_KEY: Readonly<Record<CarType, string>> = {
  boxcar: "trk-car-boxcar",
  tanker: "trk-car-tanker",
  hopper: "trk-car-hopper",
  flatcar: "trk-car-flatcar",
};

export const TRACK_TARP_COVER_KEY: Readonly<Record<CarType, string>> = {
  boxcar: "trk-tarp-cover-boxcar",
  tanker: "trk-tarp-cover-tanker",
  hopper: "trk-tarp-cover-hopper",
  flatcar: "trk-tarp-cover-flatcar",
};

/** Body height in 300px basis coordinates (from railhead at y=0 upward). */
export const TRACK_CAR_BODY_HEIGHT: Readonly<Record<CarType, number>> = {
  boxcar: 190,
  hopper: 190,
  tanker: 170,
  flatcar: 110,
};

/** Tallest drawn vertical extent (car body + tallest rider headroom) in 300px basis units. */
export const TRACK_CAR_TALLEST_CREWED = 285;

const CAR_SPRITE_GLOB = import.meta.glob("../assets/sprites/track3/*.png", {
  eager: true,
  query: "?url",
}) as Record<string, { default: string }>;

function trackArtKey(path: string): string {
  const file = path.split("/").pop() ?? "";
  return `trk-${file.replace(/\.png$/i, "")}`;
}

function isSideCarSpriteKey(key: string): boolean {
  return (
    key.startsWith("trk-car-")
    || key.startsWith("trk-tarp-cover-")
    || key.startsWith("trk-ride-")
    || key === "trk-wheel"
  );
}

/** Preload all side-view car bodies, wheels, tarp covers, and canonical riders. */
export function loadTrackCarSprites(scene: Phaser.Scene): void {
  for (const [path, mod] of Object.entries(CAR_SPRITE_GLOB)) {
    const key = trackArtKey(path);
    if (!isSideCarSpriteKey(key)) continue;
    if (!scene.textures.exists(key)) scene.load.image(key, mod.default);
  }
}

/** Crop out the painted rail strip along the bottom edge of a car body sprite. */
export function cropTrackCarBodyRail(img: Phaser.GameObjects.Image, carType: CarType): void {
  img.setCrop(0, 0, img.width, CAR_BODY_RAIL_TOP[carType]);
}

export interface SideCarSpec {
  readonly carType: CarType;
  readonly livery: number;
  readonly number: number;
  readonly crew: readonly string[];
  readonly muted?: boolean;
}

export interface BuiltSideCar {
  readonly objects: readonly Phaser.GameObjects.GameObject[];
  readonly bodyWidth: number;
  readonly bodyHeight: number;
  /** Most negative Y relative to railhead (0,0), including riders when present. */
  readonly topY: number;
}

/** Build the complete painted side-view car in 300px basis space with railhead at y=0. */
export function buildSideCarVisual(scene: Phaser.Scene, spec: SideCarSpec): BuiltSideCar {
  const objects: Phaser.GameObjects.GameObject[] = [];
  const texKey = TRACK_CAR_BODY_KEY[spec.carType] ?? TRACK_CAR_BODY_KEY.boxcar;
  const body = scene.add.image(0, 0, texKey).setOrigin(0.5, 1);
  const fill = scene.add.image(0, 0, texKey).setOrigin(0.5, 1);
  cropTrackCarBodyRail(body, spec.carType);
  cropTrackCarBodyRail(fill, spec.carType);
  const coat = asLiveryCoat(body, fill);
  setLiveryColor(coat, colorFor(spec.livery));

  const bodyH = body.height || TRACK_CAR_BODY_HEIGHT[spec.carType];
  let topY = -bodyH;

  // Draw riders first so the car body's front wall naturally occludes lower bodies.
  if (!spec.muted && spec.crew.length > 0) {
    const geom = CAR_CREW_GEOMETRY[spec.carType];
    const { pitch, slotW } = crewLayout(spec.crew.length, geom.safeSpan);
    const anchorY = -(bodyH - geom.occludeY) + geom.tuckPx;
    const totalH = geom.maxRiderH + geom.tuckPx;

    spec.crew.forEach((spriteKey, i) => {
      const station = spriteKey.replace(/^inst-/, "");
      const x = (i - (spec.crew.length - 1) / 2) * pitch;
      const rideKey = `trk-ride-${station}`;
      let img: Phaser.GameObjects.Image | null = null;
      if (scene.textures.exists(rideKey)) {
        img = scene.add.image(x, anchorY, rideKey).setOrigin(0.5, 1);
        const fit = Math.min(slotW / 106, totalH / 110, 1);
        img.setScale(fit);
        topY = Math.min(topY, anchorY - 120 * fit);
      } else if (scene.textures.exists(UI_ATLAS_KEY) && UI_SPRITES[spriteKey]) {
        const def = UI_SPRITES[spriteKey]!;
        img = scene.add.image(x, anchorY, UI_ATLAS_KEY, def.base);
        const frame = img.frame;
        img.setOrigin(
          (frame.x + frame.width / 2) / frame.realWidth,
          (frame.y + frame.height) / frame.realHeight,
        );
        const fit = Math.min(slotW / frame.width, totalH / frame.height, 1);
        img.setScale(fit);
        topY = Math.min(topY, anchorY - frame.height * fit);
      }
      if (img) objects.push(img);
    });
  }

  objects.push(body, fill);

  if (spec.muted) {
    const tarpKey = TRACK_TARP_COVER_KEY[spec.carType] ?? TRACK_TARP_COVER_KEY.boxcar;
    if (scene.textures.exists(tarpKey)) {
      objects.push(scene.add.image(0, 0, tarpKey).setOrigin(0.5, 1));
    }
  }

  if (scene.textures.exists("trk-wheel")) {
    const wheelY = -TRACK_CAR_WHEEL_R;
    const wheelD = TRACK_CAR_WHEEL_R * 2;
    objects.push(
      scene.add.image(-TRACK_CAR_W * TRACK_CAR_WHEEL_AT, wheelY, "trk-wheel").setDisplaySize(wheelD, wheelD),
      scene.add.image(TRACK_CAR_W * TRACK_CAR_WHEEL_AT, wheelY, "trk-wheel").setDisplaySize(wheelD, wheelD),
    );
  }

  const label = scene.add
    .text(0, TRACK_CAR_NAMEPLATE.cy, String(spec.number), {
      fontFamily: "'Press Start 2P', monospace",
      color: "#ffe9b0",
      stroke: "#1a1526",
      strokeThickness: 6,
    })
    .setOrigin(0.5)
    .setFontSize(TRACK_CAR_NAMEPLATE.fontPx);
  objects.push(label);

  return { objects, bodyWidth: TRACK_CAR_W, bodyHeight: bodyH, topY };
}
