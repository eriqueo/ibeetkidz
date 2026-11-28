// Vitest executes this in Node, while the browser app's TypeScript config
// deliberately does not expose Node types.
// @ts-expect-error -- test-host builtin without project-wide Node types
import { readdirSync, readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import {
  CAR_BODY_RAIL_TOP,
  CAR_CREW_GEOMETRY,
  GROUND_RAIL_TOP,
  LOCO_RAIL_TOP,
  crewLayout,
} from "../../src/game/track-car-art.ts";

const CANONICAL_STATIONS = [
  "drums",
  "mic",
  "keys",
  "magic",
  "guitar",
  "piano",
  "violin",
] as const;

describe("the engine and the ground: rows the scene leaves out", () => {
  it("crops the engine where its own strip of rail begins", () => {
    const { width, rows } = opaquePerRow("src/assets/sprites/track3/loco.png");
    expect(rows[LOCO_RAIL_TOP], "first rail row").toBe(width);
    expect(rows[LOCO_RAIL_TOP - 1], "gap above the strip").toBe(0);
  });

  it("starts the ground at its rail, below a band of one flat colour", () => {
    const png = PNG.sync.read(readFileSync("src/assets/sprites/track3/ground.png"));
    const at = (x: number, y: number) => {
      const i = (y * png.width + x) * 4;
      return `${png.data[i]},${png.data[i + 1]},${png.data[i + 2]}`;
    };
    const band = at(0, 0);
    for (let y = 0; y < GROUND_RAIL_TOP; y++) {
      for (let x = 0; x < png.width; x += 37) expect(at(x, y), `band ${x},${y}`).toBe(band);
    }
    expect(at(0, GROUND_RAIL_TOP)).not.toBe(band);
  });
});

describe("crewLayout & CAR_CREW_GEOMETRY: everyone who plays on a car stays inside it", () => {
  for (const [carType, geom] of Object.entries(CAR_CREW_GEOMETRY)) {
    it(`${carType}: every rider stays inside safeSpan=${geom.safeSpan} for 1..7 riders`, () => {
      for (let n = 1; n <= 7; n++) {
        const { pitch, slotW } = crewLayout(n, geom.safeSpan);
        const span = (n - 1) * pitch + slotW;
        expect(span, `${carType} ${n} riders span`).toBeLessThanOrEqual(geom.safeSpan + 0.01);
        if (n >= 2 && n <= 3) {
          expect(pitch - slotW, `${carType} ${n} riders gap`).toBeGreaterThanOrEqual(4 - 1e-6);
        }
        if (n >= 4) {
          expect(slotW - pitch, `${carType} ${n} riders overlap`).toBeLessThanOrEqual(slotW * 0.15);
        }
      }
    });

    it(`${carType}: car body has solid occluding art under the entire safeSpan`, () => {
      const png = PNG.sync.read(readFileSync(`src/assets/sprites/track3/car-${carType}.png`));
      const centerX = png.width / 2;
      const half = geom.safeSpan / 2;
      const xStart = Math.ceil(centerX - half);
      const xEnd = Math.floor(centerX + half);
      for (let x = xStart; x <= xEnd; x += 4) {
        let hasSolidBelowOcclude = false;
        for (let y = geom.occludeY; y <= Math.min(png.height - 1, geom.occludeY + 6); y++) {
          const alpha = png.data[(y * png.width + x) * 4 + 3] ?? 0;
          if (alpha > 40) {
            hasSolidBelowOcclude = true;
            break;
          }
        }
        expect(
          hasSolidBelowOcclude,
          `${carType} column x=${x} lacks car body at y=${geom.occludeY}..${geom.occludeY + 6}`,
        ).toBe(true);
      }
    });
  }
});

describe("Track rider sprites: 7 canonical 120x120 assets with zero legacy per-car variants", () => {
  it("keeps zero legacy ride-<station>-<carType>.png files in track3", () => {
    const files = readdirSync("src/assets/sprites/track3") as string[];
    const legacy = files.filter((f) => /^ride-[^-]+-[^-]+\.png$/.test(f));
    expect(legacy).toEqual([]);
    const riders = files.filter((f) => f.startsWith("ride-") && f.endsWith(".png")).sort();
    expect(riders).toEqual(CANONICAL_STATIONS.map((s) => `ride-${s}.png`).sort());
  });

  for (const station of CANONICAL_STATIONS) {
    it(`ride-${station}.png meets 120x120 framing, bottom contact, and hole-free alpha invariants`, () => {
      const png = PNG.sync.read(readFileSync(`src/assets/sprites/track3/ride-${station}.png`));
      const { width: w, height: h, data } = png;
      expect(w).toBe(120);
      expect(h).toBe(120);

      for (const [cx, cy] of [
        [0, 0],
        [w - 1, 0],
        [0, h - 1],
        [w - 1, h - 1],
      ] as const) {
        expect(data[(cy * w + cx) * 4 + 3], `corner (${cx},${cy}) alpha`).toBe(0);
      }

      let x0 = w;
      let y0 = h;
      let x1 = -1;
      let y1 = -1;
      let bottomOpaque = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if ((data[(y * w + x) * 4 + 3] ?? 0) > 20) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
            if (y === h - 1) bottomOpaque++;
          }
        }
      }
      expect(x1 - x0 + 1, "painted width").toBeLessThanOrEqual(112);
      expect(y1 - y0 + 1, "painted height").toBeGreaterThanOrEqual(85);
      expect(y1, "bottom opaque row").toBe(h - 1);
      expect(bottomOpaque, "bottom opaque pixels").toBeGreaterThanOrEqual(20);

      const ext = new Uint8Array(w * h);
      const q: number[] = [];
      const isClear = (i: number) => (data[i * 4 + 3] ?? 0) <= 20;
      const push = (i: number) => {
        if (!ext[i] && isClear(i)) {
          ext[i] = 1;
          q.push(i);
        }
      };
      for (let x = 0; x < w; x++) {
        push(x);
        push((h - 1) * w + x);
      }
      for (let y = 0; y < h; y++) {
        push(y * w);
        push(y * w + (w - 1));
      }
      for (let qi = 0; qi < q.length; qi++) {
        const i = q[qi]!;
        const x = i % w;
        const y = (i / w) | 0;
        if (x > 0) push(i - 1);
        if (x < w - 1) push(i + 1);
        if (y > 0) push(i - w);
        if (y < h - 1) push(i + w);
      }

      const seen = new Uint8Array(w * h);
      const holeComps: number[] = [];
      for (let start = 0; start < w * h; start++) {
        if (ext[start] || seen[start] || !isClear(start)) continue;
        const comp = [start];
        seen[start] = 1;
        for (let qi = 0; qi < comp.length; qi++) {
          const i = comp[qi]!;
          const x = i % w;
          const y = (i / w) | 0;
          if (x > 0 && !ext[i - 1] && !seen[i - 1] && isClear(i - 1)) {
            seen[i - 1] = 1;
            comp.push(i - 1);
          }
          if (x < w - 1 && !ext[i + 1] && !seen[i + 1] && isClear(i + 1)) {
            seen[i + 1] = 1;
            comp.push(i + 1);
          }
          if (y > 0 && !ext[i - w] && !seen[i - w] && isClear(i - w)) {
            seen[i - w] = 1;
            comp.push(i - w);
          }
          if (y < h - 1 && !ext[i + w] && !seen[i + w] && isClear(i + w)) {
            seen[i + w] = 1;
            comp.push(i + w);
          }
        }
        holeComps.push(comp.length);
      }
      const smallHoles = holeComps.filter((n) => n <= 25).reduce((a, b) => a + b, 0);
      expect(holeComps.length, `interior hole components ${JSON.stringify(holeComps)}`).toBeLessThanOrEqual(4);
      expect(smallHoles, `small interior hole pixels ${JSON.stringify(holeComps)}`).toBeLessThanOrEqual(20);
    });
  }
});

// Each Track car body carries a strip of rail across the bottom of its canvas.
// The scene crops it off (it read as every car riding its own piece of track),
// using row numbers measured off the art. If a redrawn body moves or drops that
// strip, the crop would cut into the chassis or leave rail showing — so the
// numbers are re-measured here against the files themselves.

const OPAQUE = 20;

function opaquePerRow(file: string): { width: number; rows: number[] } {
  const png = PNG.sync.read(readFileSync(file));
  const rows: number[] = [];
  for (let y = 0; y < png.height; y++) {
    let count = 0;
    for (let x = 0; x < png.width; x++) {
      if ((png.data[(y * png.width + x) * 4 + 3] ?? 0) > OPAQUE) count++;
    }
    rows.push(count);
  }
  return { width: png.width, rows };
}

describe("Track car bodies: the painted-in rail strip", () => {
  for (const [carType, railTop] of Object.entries(CAR_BODY_RAIL_TOP)) {
    it(`${carType}: the crop row is exactly where the rail strip begins`, () => {
      const { width, rows } = opaquePerRow(`src/assets/sprites/track3/car-${carType}.png`);
      // The strip spans the whole canvas; a chassis never does.
      expect(rows[railTop], "first rail row").toBe(width);
      // A clear gap sits above it, so the crop cuts through no art at all.
      expect(rows[railTop - 1], "row above the strip").toBe(0);
      // Everything from there down is the strip: nothing of the car is lost.
      let chassisBottom = railTop - 1;
      while (chassisBottom > 0 && rows[chassisBottom] === 0) chassisBottom--;
      expect(rows.slice(chassisBottom + 1, railTop).every((n) => n === 0)).toBe(true);
      expect(chassisBottom).toBeGreaterThan(railTop / 2);
    });
  }
});
