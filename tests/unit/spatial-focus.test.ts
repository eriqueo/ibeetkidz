import { describe, expect, it } from "vitest";
import {
  pickInitialFocus,
  pickNextFocus,
  pickTabFocus,
  rectCenter,
  type FocusCandidate,
} from "../../src/game/input/spatial-focus";

function box(id: string, x: number, y: number, width = 80, height = 80): FocusCandidate<string> {
  return { target: id, rect: { x, y, width, height } };
}

describe("spatial-focus", () => {
  it("computes rectangle centers and reading-order initial focus", () => {
    expect(rectCenter({ x: 100, y: 200, width: 40, height: 60 })).toEqual({ x: 120, y: 230 });
    expect(pickInitialFocus([])).toBeNull();

    const items = [
      box("bottom-left", 50, 200),
      box("top-right", 300, 40),
      box("top-left", 50, 46), // within 22 px vertical band of top-right
    ];
    expect(pickInitialFocus(items)?.target).toBe("top-left");
  });

  it("navigates cleanly in a 2D grid without jittered cross-axis hijacking", () => {
    const grid = [
      box("a", 100, 100),
      box("b", 200, 100),
      box("c", 104, 210), // directly below `a`, slight +4 px jitter
      box("d", 200, 210),
    ];

    expect(pickNextFocus(grid[0]!, grid, "right")?.target).toBe("b");
    expect(pickNextFocus(grid[1]!, grid, "left")?.target).toBe("a");
    expect(pickNextFocus(grid[0]!, grid, "down")?.target).toBe("c");
    expect(pickNextFocus(grid[2]!, grid, "up")?.target).toBe("a");
    // Pressing right from `b` has nothing to its right and must NOT jump down to `d`.
    expect(pickNextFocus(grid[1]!, grid, "right")).toBeNull();
    // Pressing right from `c` goes to `d`, not right/up or nowhere.
    expect(pickNextFocus(grid[2]!, grid, "right")?.target).toBe("d");
    // Pressing right from `a` with `b` removed must NOT jump down to jittered `c`.
    expect(pickNextFocus(grid[0]!, [grid[0]!, grid[2]!], "right")).toBeNull();
  });

  it("reaches offset controls from a wide bar like a speed slider", () => {
    const slider = box("speed-slider", 200, 620, 880, 48);
    const leftHud = box("back", 40, 520, 80, 60);
    const rightHud = box("done", 980, 520, 80, 60);
    const candidates = [slider, leftHud, rightHud];

    expect(pickNextFocus(slider, candidates, "up")?.target).toBe("done");
  });

  it("wraps forwards and backwards in Tab reading order", () => {
    const items = [
      box("row2-a", 100, 200),
      box("row1-b", 240, 40),
      box("row1-a", 100, 48),
      box("row2-b", 240, 204),
    ];

    const first = pickTabFocus(null, items, false);
    expect(first?.target).toBe("row1-a");
    const second = pickTabFocus(first, items, false);
    expect(second?.target).toBe("row1-b");
    const third = pickTabFocus(second, items, false);
    expect(third?.target).toBe("row2-a");
    const fourth = pickTabFocus(third, items, false);
    expect(fourth?.target).toBe("row2-b");
    expect(pickTabFocus(fourth, items, false)?.target).toBe("row1-a");
    expect(pickTabFocus(first, items, true)?.target).toBe("row2-b");
    expect(pickTabFocus(null, [], false)).toBeNull();
  });
});
