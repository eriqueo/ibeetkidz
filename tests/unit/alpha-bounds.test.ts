import { describe, expect, it } from "vitest";
import {
  computeAlphaContentBox,
  computeCropRectAndOrigin,
} from "../../src/game/alpha-bounds.ts";

describe("computeAlphaContentBox", () => {
  it("ignores stray low-alpha chroma pixels below threshold 40", () => {
    const alpha = new Uint8Array(10 * 10);
    // Stray dust pixel at (0, 0) and (9, 9)
    alpha[0] = 33;
    alpha[99] = 40;
    // Real art in [2..5] × [3..7]
    for (let y = 3; y <= 7; y++) {
      for (let x = 2; x <= 5; x++) {
        alpha[y * 10 + x] = 255;
      }
    }
    expect(computeAlphaContentBox(alpha, 10, 10, 40)).toEqual([0.2, 0.3, 0.6, 0.8]);
  });

  it("falls back to full canvas when no pixel exceeds threshold", () => {
    const alpha = new Uint8Array(4 * 4);
    alpha[5] = 40;
    expect(computeAlphaContentBox(alpha, 4, 4, 40)).toEqual([0, 0, 1, 1]);
  });
});

describe("computeCropRectAndOrigin", () => {
  it("pads visible alpha by 1px clamped to bounds and keeps canvas center invariant", () => {
    const w = 100;
    const h = 80;
    const alpha = new Uint8Array(w * h);
    // Asymmetric painted block [10..29] × [5..24]
    for (let y = 5; y <= 24; y++) {
      for (let x = 10; x <= 29; x++) {
        alpha[y * w + x] = 180;
      }
    }
    const crop = computeCropRectAndOrigin(alpha, w, h, 1);
    expect(crop.left).toBe(9);
    expect(crop.top).toBe(4);
    expect(crop.width).toBe(22);
    expect(crop.height).toBe(22);

    // Arbitrary canvas point (px, py) relative to cropped origin equals point relative to original center.
    const px = 21;
    const py = 17;
    expect((px - crop.left) - crop.origin[0] * crop.width).toBeCloseTo(px - w / 2, 10);
    expect((py - crop.top) - crop.origin[1] * crop.height).toBeCloseTo(py - h / 2, 10);
  });

  it("clamps padding at the original image edges", () => {
    const alpha = new Uint8Array(10 * 10);
    alpha[0] = 255;
    alpha[99] = 255;
    const crop = computeCropRectAndOrigin(alpha, 10, 10, 1);
    expect(crop).toEqual({
      left: 0,
      top: 0,
      width: 10,
      height: 10,
      origin: [0.5, 0.5],
    });
  });

  it("throws when artwork has no visible pixels", () => {
    expect(() => computeCropRectAndOrigin(new Uint8Array(16), 4, 4, 1)).toThrow(
      "Artwork has no visible pixels",
    );
  });
});
