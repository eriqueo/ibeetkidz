/** Pure screen-space terrain, tunnel partition, and consist geometry helpers for TrackV3Scene. */

export type TunnelPhase = "off" | "entering" | "inside" | "exiting";

export interface ScreenSpan {
  readonly x: number;
  readonly width: number;
}

export interface TunnelRegion {
  readonly portalX: number;
  readonly backdropSeamX: number;
  readonly groundSeamX: number;
  readonly enclosureX: number;
  readonly enclosureWidth: number;
  readonly daylightX: number;
  readonly daylightWidth: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Clip an item with a screen-space span to the daylight portion outside the tunnel. */
export function clipSpanToDaylight<T extends { span: ScreenSpan }>(
  item: T | null,
  tunnelPhase: TunnelPhase,
  groundSeamX: number,
  viewW: number,
): T | null {
  if (!item || tunnelPhase === "off") return item;
  // Entering (and inside) the enclosure is on the right; exiting, on the left.
  const dayLeft = tunnelPhase === "exiting" ? groundSeamX : 0;
  const dayRight = tunnelPhase === "exiting" ? viewW : groundSeamX;
  const left = Math.max(item.span.x, dayLeft);
  const right = Math.min(item.span.x + item.span.width, dayRight);
  return right - left > 0 ? { ...item, span: { x: left, width: right - left } } : null;
}

/** Screen x of the consist's nose and each car's centre, left to right. */
export function computeConsistLayout(
  carCount: number,
  trainScale: number,
  surge: number,
  viewW: number,
  locoW: number,
  carW: number,
  coupling: number,
  noseXFrac: number,
): { noseX: number; carX: number[] } {
  const trainLen = (locoW + carCount * (carW + coupling)) * trainScale;
  const baseNoseX = trainLen + 160 <= viewW ? (viewW + trainLen) / 2 : viewW * noseXFrac;
  const carX: number[] = [];
  let right = baseNoseX - (locoW + coupling) * trainScale;
  for (let i = 0; i < carCount; i++) {
    carX.push(right - (carW * trainScale) / 2 + surge);
    right -= (carW + coupling) * trainScale;
  }
  return { noseX: baseNoseX + surge, carX };
}

/** Partition the viewport horizontally between tunnel enclosure and daylight at the portal seams. */
export function computeTunnelRegion(
  portalX: number,
  backdropSeam: number,
  groundSeam: number,
  enclosureOnRight: boolean,
  viewW: number,
): TunnelRegion {
  const backdropSeamX = clamp(backdropSeam, 0, viewW);
  const groundSeamX = clamp(groundSeam, 0, viewW);
  const enclosureX = enclosureOnRight ? backdropSeamX : 0;
  const enclosureWidth = enclosureOnRight ? viewW - backdropSeamX : backdropSeamX;
  const daylightX = enclosureOnRight ? 0 : backdropSeamX;
  const daylightWidth = viewW - enclosureWidth;
  return {
    portalX,
    backdropSeamX,
    groundSeamX,
    enclosureX,
    enclosureWidth,
    daylightX,
    daylightWidth,
  };
}

/** Clamp a terrain caption's x position inside both its terrain span and the screen bounds. */
export function computeTerrainLabelX(span: ScreenSpan, halfText: number, viewW: number): number {
  const wanted = span.x + span.width / 2;
  const lo = Math.max(halfText, span.x + halfText);
  const hi = Math.min(viewW - halfText, span.x + span.width - halfText);
  return Math.round(hi >= lo ? Math.min(hi, Math.max(lo, wanted)) : wanted);
}
