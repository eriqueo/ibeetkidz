// Facts measured off the delivered `track3/car-*.png` bodies. Kept outside the
// scene so the unit suite can re-measure them against the files — a real
// `import Phaser` cannot load under jsdom.
import type { CarType } from "../core/types.ts";

/** Per-car rider placement bounds on the 300px Track car canvas. Each car body
 *  has a different top contour and safe horizontal width before tapering down
 *  at the ends; anchoring riders behind `occludeY` inside `safeSpan` keeps
 *  every passenger attached to the car with zero overhang. */
export interface CarCrewGeometry {
  /** Safe horizontal span along the car's actual top surface (px on 300px canvas). */
  readonly safeSpan: number;
  /** Canvas Y of the car's top occluding edge (roof / rim / barrel / deck). */
  readonly occludeY: number;
  /** Pixels the rider's bottom edge tucks behind the occluding edge (prevents gaps on tilt/bob). */
  readonly tuckPx: number;
  /** Max drawn painted height of a rider visible above `occludeY` (px). */
  readonly maxRiderH: number;
}

export const CAR_CREW_GEOMETRY: Readonly<Record<CarType, CarCrewGeometry>> = {
  boxcar: { safeSpan: 220, occludeY: 1, tuckPx: 10, maxRiderH: 96 },
  hopper: { safeSpan: 220, occludeY: 12, tuckPx: 12, maxRiderH: 96 },
  tanker: { safeSpan: 192, occludeY: 28, tuckPx: 10, maxRiderH: 98 },
  flatcar: { safeSpan: 236, occludeY: 8, tuckPx: 8, maxRiderH: 102 },
};

const MAX_RIDER_W = 94;
const MIN_RIDER_GAP = 4;

/** How far apart `count` riders stand inside `safeSpan`, and how wide each may
 *  be drawn. Up to three riders keep a clean gap; larger crews tuck gently at
 *  the shoulders (at most 14%) while keeping outer edges strictly within
 *  `[-safeSpan/2, +safeSpan/2]`. */
export function crewLayout(
  count: number,
  safeSpan: number,
): { readonly pitch: number; readonly slotW: number } {
  const n = Math.max(1, count);
  if (n === 1) {
    return { pitch: 0, slotW: Math.min(MAX_RIDER_W, safeSpan) };
  }
  if (n <= 3) {
    const slotW = Math.min(MAX_RIDER_W, Math.floor((safeSpan - (n - 1) * MIN_RIDER_GAP) / n));
    const pitch = Math.min(slotW + 8, (safeSpan - slotW) / (n - 1));
    return { pitch, slotW };
  }
  const nonOverlap = (safeSpan - (n - 1) * MIN_RIDER_GAP) / n;
  const tucked = Math.min(62, safeSpan / (1 + (n - 1) * 0.86));
  const slotW = Math.min(MAX_RIDER_W, Math.max(nonOverlap, tucked));
  const pitch = (safeSpan - slotW) / (n - 1);
  return { pitch, slotW };
}

/** The first row of the strip of TRACK painted across the bottom of each body
 *  canvas (full width, below a clear gap under the chassis). Drawn, it made
 *  every car carry its own short piece of rail, floating at wheel height and
 *  washed in the car's livery — over the real rail the world already draws.
 *  The scene crops the body above this row; the art files are untouched, and
 *  the canvas bottom is still the railhead. */

/** The same strip on the engine (`track3/loco.png`, 380 × 220): rail from row
 *  201 down, a clear gap above it. */
export const LOCO_RAIL_TOP = 201;

/** Rows of `track3/ground.png` above its rail: a flat dark band. Drawn above
 *  the rail, it read as a road the train rolled along with the track's top
 *  "cut off" (Eric, 2026-10-05). The ground is drawn from the rail down. */
export const GROUND_RAIL_TOP = 30;

export const CAR_BODY_RAIL_TOP: Readonly<Record<CarType, number>> = {
  boxcar: 170,
  tanker: 153,
  hopper: 170,
  flatcar: 88,
};
