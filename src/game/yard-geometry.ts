// Where every car in the Yard sits, as pure arithmetic.
//
// Phaser-free on purpose (`YardScene` imports Phaser, which cannot load under
// jsdom; `tests/unit/yard-layout.test.ts` imports this module directly).
import { YARD_SIDINGS_V2, YARD_LAYOUT_V2 } from "./scene-layout.ts";

/** Canonical 300px side-view basis width shared with TrackV3Scene cars. */
export const YARD_CAR_BASIS = 300;
/** Tallest side-view body height (boxcar/hopper) in 300px basis units. */
export const YARD_CAR_BODY_H = 190;
/** Tallest side-view car + riders headroom in 300px basis units. */
export const YARD_CAR_CREWED_H = 285;
/** Assembly-line cars are slightly larger than parked siding cars, utilizing the wide upper yard span. */
export const YARD_TRAIN_CAR_W = 0.06;
export const YARD_TRAIN_CAR_H = 0.104;
export const YARD_TRAIN_COUPLING = 1.035;

export interface SlotRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Centre + size of palette slot `i` within a contained-image rect. Cars fill
 *  the 4 sidings top→bottom, then wrap to the next column.
 *
 *  `cy` is the near RAIL line where wheels rest; the body grows upward from `cy`. */
export function paletteSlot(
  rect: SlotRect,
  i: number,
): { cx: number; cy: number; w: number; h: number } {
  const row = i % YARD_SIDINGS_V2.rows;
  const col = Math.floor(i / YARD_SIDINGS_V2.rows);
  return {
    cx:
      rect.x +
      rect.width * (YARD_SIDINGS_V2.x0 + YARD_SIDINGS_V2.carW / 2 + col * YARD_SIDINGS_V2.dx),
    cy: rect.y + rect.height * (YARD_SIDINGS_V2.railY[row] ?? YARD_SIDINGS_V2.railY[0]!),
    w: rect.width * YARD_SIDINGS_V2.carW,
    h: rect.height * YARD_SIDINGS_V2.carH,
  };
}

/** Horizontal pitch between assembly-line slots: one train car plus a subtle coupling gap. */
export function trainStep(rect: SlotRect): number {
  return rect.width * YARD_TRAIN_CAR_W * YARD_TRAIN_COUPLING;
}

/** How many cars the painted straight shows at once. */
export function trainPageSize(rect: SlotRect): number {
  const w = rect.width * YARD_TRAIN_CAR_W;
  const span = rect.width * YARD_LAYOUT_V2.assemblyLine.w;
  return Math.max(1, Math.floor((span - w) / trainStep(rect) + 1e-9) + 1);
}

/** The first car shown, kept so the straight is never part-empty while cars
 *  are hidden off one end. */
export function clampTrainOffset(rect: SlotRect, count: number, offset: number): number {
  const max = Math.max(0, count - trainPageSize(rect));
  return Math.max(0, Math.min(max, Math.round(offset)));
}

/** Centre + size of assembly-line slot `i` (left→right along the top track),
 *  with the line scrolled so car `offset` is first. */
export function trainSlot(
  rect: SlotRect,
  i: number,
  offset = 0,
): { cx: number; cy: number; w: number; h: number } {
  const a = YARD_LAYOUT_V2.assemblyLine;
  const w = rect.width * YARD_TRAIN_CAR_W;
  const h = rect.height * YARD_TRAIN_CAR_H;
  const startX = rect.x + rect.width * a.x + w / 2;
  return {
    cx: startX + (i - offset) * trainStep(rect),
    cy: rect.y + rect.height * (a.y + a.h / 2),
    w,
    h,
  };
}

/** Which assembly-line slot a car dropped at screen `x` belongs in. */
export function trainIndexAtX(
  rect: SlotRect,
  x: number,
  count: number,
  offset = 0,
): number {
  if (count <= 1) return 0;
  const a = YARD_LAYOUT_V2.assemblyLine;
  const w = rect.width * YARD_TRAIN_CAR_W;
  const startX = rect.x + rect.width * a.x + w / 2;
  const raw = Math.round((x - startX) / trainStep(rect)) + offset;
  const last = Math.min(count - 1, offset + trainPageSize(rect) - 1);
  return Math.max(offset, Math.min(last, raw));
}

/** Move item `from` to index `to`, returning a new array. */
export function moveTrainOrder<T>(ids: readonly T[], from: number, to: number): T[] {
  const next = [...ids];
  if (from === to || from < 0 || from >= next.length) return next;
  const [moved] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, moved!);
  return next;
}

/** Uniform scale for a 300px-basis side-view car inside a slot — both axes bind. */
export function carFitScale(
  slot: { w: number; h: number },
  basisSize: number = YARD_CAR_BASIS,
): number {
  return Math.min(slot.w, slot.h) / basisSize;
}

/** Centre + size of an optional custom name plate below `slot`, bounded by `pitchX`. */
export function namePlateBox(
  rect: SlotRect,
  slot: { cx: number; cy: number },
  pitchX: number,
): { cx: number; cy: number; w: number; h: number; maxW: number } {
  const s = YARD_SIDINGS_V2;
  const h = rect.width * s.plateH;
  return {
    cx: slot.cx,
    cy: slot.cy + rect.width * s.plateGap + h / 2,
    w: rect.width * s.plateW,
    h,
    maxW: pitchX,
  };
}

/** Tallest uncrewed car body height in basis px. */
export const TALLEST_CAR_BODY = YARD_CAR_BODY_H;
export const PALETTE_DIR = "E" as const;
