import { describe, expect, it } from "vitest";
import {
  clipSpanToDaylight,
  computeConsistLayout,
  computeTerrainLabelX,
  computeTunnelRegion,
} from "../../src/game/track/track-terrain-math.ts";

describe("track-terrain-math", () => {
  it("clipSpanToDaylight leaves items untouched when tunnel is off and clips entering vs exiting spans", () => {
    const item = { id: "bridge", span: { x: 200, width: 600 } };
    expect(clipSpanToDaylight(item, "off", 500, 1280)).toBe(item);
    expect(clipSpanToDaylight(null, "entering", 500, 1280)).toBeNull();

    // Entering: daylight is [0, groundSeamX].
    expect(clipSpanToDaylight(item, "entering", 500, 1280)).toEqual({
      id: "bridge",
      span: { x: 200, width: 300 },
    });
    expect(clipSpanToDaylight(item, "inside", 100, 1280)).toBeNull();

    // Exiting: daylight is [groundSeamX, viewW].
    expect(clipSpanToDaylight(item, "exiting", 500, 1280)).toEqual({
      id: "bridge",
      span: { x: 500, width: 300 },
    });
  });

  it("computeConsistLayout centres short consists and anchors long consists by noseXFrac with surge", () => {
    const short = computeConsistLayout(1, 1, 12, 1280, 380, 300, 20, 0.85);
    // trainLen = 380 + 320 = 700; baseNoseX = (1280 + 700) / 2 = 990
    expect(short.noseX).toBe(1002);
    expect(short.carX).toEqual([990 - 400 - 150 + 12]);

    const long = computeConsistLayout(5, 1, -8, 1280, 380, 300, 20, 0.85);
    // trainLen = 380 + 5*320 = 1980; 1980 + 160 > 1280 -> baseNoseX = 1280 * 0.85 = 1088
    expect(long.noseX).toBe(1080);
    expect(long.carX).toHaveLength(5);
    expect(long.carX[0]).toBe(1088 - 400 - 150 - 8);
  });

  it("computeTunnelRegion partitions screen width cleanly and clamps seams", () => {
    const entering = computeTunnelRegion(700, 1020, 1400, true, 1280);
    expect(entering).toEqual({
      portalX: 700,
      backdropSeamX: 1020,
      groundSeamX: 1280,
      enclosureX: 1020,
      enclosureWidth: 260,
      daylightX: 0,
      daylightWidth: 1020,
    });
    expect(entering.enclosureWidth + entering.daylightWidth).toBe(1280);

    const exiting = computeTunnelRegion(-100, -20, 200, false, 1280);
    expect(exiting).toEqual({
      portalX: -100,
      backdropSeamX: 0,
      groundSeamX: 200,
      enclosureX: 0,
      enclosureWidth: 0,
      daylightX: 0,
      daylightWidth: 1280,
    });
  });

  it("computeTerrainLabelX keeps caption inside both span and screen", () => {
    expect(computeTerrainLabelX({ x: -100, width: 500 }, 80, 1280)).toBe(150);
    expect(computeTerrainLabelX({ x: 900, width: 500 }, 80, 1280)).toBe(1150);
    expect(computeTerrainLabelX({ x: 10, width: 60 }, 80, 1280)).toBe(40);
  });
});
