// Yard palette geometry.
//
// Arithmetic regression guards for siding spacing, side-view car scaling,
// assembly-line page size, and drag-to-reorder indexing.

import { describe, expect, it } from "vitest";
import {
  paletteSlot,
  trainSlot,
  trainStep,
  trainPageSize,
  clampTrainOffset,
  trainIndexAtX,
  moveTrainOrder,
  carFitScale,
  namePlateBox,
  PALETTE_DIR,
  TALLEST_CAR_BODY,
  YARD_CAR_BASIS,
  YARD_CAR_CREWED_H,
  YARD_TRAIN_CAR_W,
  type SlotRect,
} from "../../src/game/yard-geometry.ts";
import { YARD_SIDINGS_V2, YARD_LAYOUT_V2 } from "../../src/game/scene-layout.ts";
import { MAX_CARS } from "../../src/core/types.ts";

/** The reference canvas every fraction in `scene-layout.ts` is authored against. */
const REF: SlotRect = { x: 0, y: 0, width: 2560, height: 1440 };
/** A small 16:9 canvas — the fractions are ratios, so both must hold. */
const SMALL: SlotRect = { x: 0, y: 0, width: 1280, height: 720 };

const BODY_HEIGHTS = [190, 170, 190, 110] as const;

describe("carFitScale — the axis that binds", () => {
  it("fits the basis cell to the SMALLER of the two axes", () => {
    expect(carFitScale({ w: 200, h: 150 }, 300)).toBe(0.5); // height binds
    expect(carFitScale({ w: 150, h: 200 }, 300)).toBe(0.5); // width binds
  });

  it("binds siding cars vertically so height never exceeds siding pitch", () => {
    const slot = paletteSlot(REF, 0);
    expect(carFitScale(slot)).toBeCloseTo(slot.h / YARD_CAR_BASIS, 6);
  });
});

describe("every siding car clears the siding above it", () => {
  for (const rect of [REF, SMALL]) {
    it(`holds at ${rect.width}×${rect.height} for every siding pair`, () => {
      for (let row = 0; row + 1 < YARD_SIDINGS_V2.rows; row += 1) {
        const slot = paletteSlot(rect, row);
        const next = paletteSlot(rect, row + 1);
        const pitch = next.cy - slot.cy;
        const railY = YARD_SIDINGS_V2.railY;
        expect(pitch).toBeCloseTo(rect.height * (railY[row + 1]! - railY[row]!), 6);

        const chip = namePlateBox(rect, slot, rect.width * YARD_SIDINGS_V2.dx);
        const chipBottom = chip.cy + chip.h / 2;
        for (const h of BODY_HEIGHTS) {
          const bodyTopOfNextCar = next.cy - h * carFitScale(next);
          expect(chipBottom, `row ${row} → ${row + 1}, h=${h}`).toBeLessThan(bodyTopOfNextCar);
        }
        // Crewed cars also clear the siding rail above them.
        expect(YARD_CAR_CREWED_H * carFitScale(next)).toBeLessThan(pitch);
      }
    });
  }

  it("stands each car on the measured near railhead of its own siding", () => {
    expect(YARD_SIDINGS_V2.railY).toEqual([0.5167, 0.6021, 0.6826, 0.7667]);
    for (let row = 0; row < YARD_SIDINGS_V2.rows; row += 1) {
      expect(paletteSlot(REF, row).cy).toBeCloseTo(REF.height * YARD_SIDINGS_V2.railY[row]!, 6);
    }
  });

  it("leaves the tallest body clear of the siding above it", () => {
    const slot = paletteSlot(REF, 1);
    const above = paletteSlot(REF, 0);
    const tallest = TALLEST_CAR_BODY * carFitScale(slot);
    expect(slot.cy - tallest).toBeGreaterThan(above.cy);
  });
});

describe("paletteSlot — every car, 4 sidings, no collisions", () => {
  it("fills the sidings top to bottom, then wraps to the next column", () => {
    const rows = YARD_SIDINGS_V2.rows;
    const first = paletteSlot(REF, 0);
    expect(paletteSlot(REF, rows).cy).toBeCloseTo(first.cy, 6);
    expect(paletteSlot(REF, rows).cx).toBeGreaterThan(first.cx);
  });

  it("keeps every pair of the MAX_CARS slots apart on at least one axis", () => {
    const slots = Array.from({ length: MAX_CARS }, (_, i) => paletteSlot(REF, i));
    for (let a = 0; a < slots.length; a += 1) {
      for (let b = a + 1; b < slots.length; b += 1) {
        const A = slots[a]!;
        const B = slots[b]!;
        const w = YARD_CAR_BASIS * carFitScale(A);
        const dx = Math.abs(A.cx - B.cx);
        const dy = Math.abs(A.cy - B.cy);
        expect(dx < w && dy < 1).toBe(false);
      }
    }
  });

  it("starts clear of the buffer stops at the left end of the rails", () => {
    const first = paletteSlot(REF, 0);
    expect(first.cx / REF.width).toBeGreaterThan(0.12);
  });
});

describe("assembly line", () => {
  it("never packs cars closer than a car's width, however long the train (card C6)", () => {
    const w = REF.width * YARD_TRAIN_CAR_W;
    expect(trainStep(REF)).toBeGreaterThanOrEqual(w);
  });

  it("keeps every car on show on the painted straight", () => {
    const a = YARD_LAYOUT_V2.assemblyLine;
    const page = trainPageSize(REF);
    expect(page).toBeGreaterThanOrEqual(MAX_CARS);
    const last = trainSlot(REF, page - 1);
    expect(last.cx + last.w / 2).toBeLessThanOrEqual(REF.width * (a.x + a.w) + 1);
    expect(trainSlot(REF, 7, 7).cx).toBeCloseTo(trainSlot(REF, 0).cx);
  });

  it("scrolls no further than the last car on the straight", () => {
    const page = trainPageSize(REF);
    expect(clampTrainOffset(REF, page - 2, 5)).toBe(0);
    expect(clampTrainOffset(REF, page + 6, 99)).toBe(6);
    expect(clampTrainOffset(REF, page + 6, -3)).toBe(0);
  });

  it("gives each car a name chip no wider than the gap to the next car", () => {
    const step = trainStep(REF);
    const chip = namePlateBox(REF, trainSlot(REF, 0), step);
    expect(chip.maxW).toBeLessThanOrEqual(step);
    expect(chip.w).toBeLessThanOrEqual(chip.maxW);
  });
});

describe("drag-to-reorder on the assembly line", () => {
  it("maps a drop x back to the slot it landed on", () => {
    const count = 5;
    for (let i = 0; i < count; i += 1) {
      const slot = trainSlot(REF, i);
      expect(trainIndexAtX(REF, slot.cx, count)).toBe(i);
    }
  });

  it("maps a drop on a scrolled line to the car shown there", () => {
    const count = trainPageSize(REF) + 4;
    const offset = 3;
    const slot = trainSlot(REF, 5, offset);
    expect(trainIndexAtX(REF, slot.cx, count, offset)).toBe(5);
    expect(trainIndexAtX(REF, -99999, count, offset)).toBe(offset);
  });

  it("clamps a drag off either end to first/last instead of out of the train", () => {
    expect(trainIndexAtX(REF, -99999, 5)).toBe(0);
    expect(trainIndexAtX(REF, 99999, 5)).toBe(4);
    expect(trainIndexAtX(REF, 12345, 1)).toBe(0);
  });

  it("snaps to the NEAREST slot, not the one it passed", () => {
    const count = 4;
    const a = trainSlot(REF, 1);
    const b = trainSlot(REF, 2);
    expect(trainIndexAtX(REF, a.cx + (b.cx - a.cx) * 0.4, count)).toBe(1);
    expect(trainIndexAtX(REF, a.cx + (b.cx - a.cx) * 0.6, count)).toBe(2);
  });

  it("MOVES a car through the order rather than swapping two", () => {
    expect(moveTrainOrder(["a", "b", "c", "d"], 0, 3)).toEqual(["b", "c", "d", "a"]);
    expect(moveTrainOrder(["a", "b", "c", "d"], 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveTrainOrder(["a", "b", "c", "d"], 1, 2)).toEqual(["a", "c", "b", "d"]);
  });

  it("is a no-op for a drag that lands where it started, and never loses a car", () => {
    const ids = ["a", "b", "c", "d"];
    expect(moveTrainOrder(ids, 2, 2)).toEqual(ids);
    for (let from = 0; from < ids.length; from += 1) {
      for (let to = 0; to < ids.length; to += 1) {
        expect([...moveTrainOrder(ids, from, to)].sort()).toEqual([...ids].sort());
      }
    }
  });
});

describe("palette orientation", () => {
  it("faces cars along the rails, not across them", () => {
    expect(PALETTE_DIR).toBe("E");
  });
});
