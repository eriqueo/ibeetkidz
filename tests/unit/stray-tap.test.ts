import { beforeEach, describe, expect, it } from "vitest";
import { REPEAT_CSS_PX, REPEAT_MS, StrayTapFilter, type Control } from "../../src/game/stray-tap.ts";

const control = (name: string): Control => ({ target: {}, name });

describe("StrayTapFilter", () => {
  let filter: StrayTapFilter;
  let under: Control | null;
  const tap = (time: number, x = 100) => filter.isStray({ time, x, y: 100 }, () => under);

  beforeEach(() => {
    filter = new StrayTapFilter();
    under = control("yard/workshop");
  });

  it("drops the second tap of a double tap when the first one changed the screen", () => {
    expect(tap(1000)).toBe(false);
    under = control("workshop/map");
    expect(tap(1200)).toBe(true);
  });

  it("lets a repeated tap on the same control through", () => {
    expect([tap(1000), tap(1100), tap(1200)]).toEqual([false, false, false]);
  });

  it("knows a control that was relabelled or redrawn", () => {
    const button = {};
    under = { target: button, name: "record" };
    tap(1000);
    under = { target: button, name: "stop" };
    expect(tap(1200)).toBe(false);
    under = control("stop");
    expect(tap(1400)).toBe(false);
    under = control("");
    tap(3000);
    under = control("");
    expect(tap(3100)).toBe(true);
  });

  it("keeps mashing harmless until the child pauses", () => {
    tap(1000);
    under = control("workshop/map");
    expect([tap(1300), tap(1600), tap(1900)]).toEqual([true, true, true]);
    expect(tap(1900 + REPEAT_MS)).toBe(false);
  });

  it("does not hold back a tap somewhere else", () => {
    tap(1000);
    under = control("workshop/map");
    expect(tap(1100, 100 + REPEAT_CSS_PX)).toBe(false);
  });

  it("does not hold back a first tap after tapping on nothing", () => {
    under = null;
    tap(1000);
    under = control("map/yard");
    expect(tap(1100)).toBe(false);
  });
});
