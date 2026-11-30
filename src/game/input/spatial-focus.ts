/**
 * Pure 2D spatial focus geometry and reading-order traversal.
 *
 * Intentionally Phaser-free so Vitest can verify directional picking, wrapping
 * Tab order, and edge cases without a DOM or WebGL canvas.
 */

export type NavDir = "up" | "down" | "left" | "right";

export interface FocusRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FocusCandidate<T = unknown> {
  target: T;
  rect: FocusRect;
  /** Optional tie-breaker area; defaults to rect.width * rect.height. */
  area?: number;
}

export function rectCenter(r: FocusRect): { x: number; y: number } {
  return {
    x: r.x + r.width * 0.5,
    y: r.y + r.height * 0.5,
  };
}

/**
 * Group candidates into top-to-bottom row bands so reading order (`Tab`)
 * stays transitive across slightly varied button heights.
 */
function sortReadingOrder<T>(candidates: readonly FocusCandidate<T>[]): FocusCandidate<T>[] {
  if (candidates.length <= 1) return [...candidates];
  const withCenter = candidates.map((c) => ({ c, center: rectCenter(c.rect) }));
  withCenter.sort((a, b) => a.center.y - b.center.y || a.center.x - b.center.x);

  const ROW_BAND_PX = 22;
  const rows: { anchorY: number; items: typeof withCenter }[] = [];
  for (const item of withCenter) {
    const last = rows[rows.length - 1];
    if (last && item.center.y - last.anchorY <= ROW_BAND_PX) {
      last.items.push(item);
    } else {
      rows.push({ anchorY: item.center.y, items: [item] });
    }
  }

  const ordered: FocusCandidate<T>[] = [];
  for (const row of rows) {
    row.items.sort((a, b) => a.center.x - b.center.x || a.center.y - b.center.y);
    for (const item of row.items) ordered.push(item.c);
  }
  return ordered;
}

export function pickInitialFocus<T>(candidates: readonly FocusCandidate<T>[]): FocusCandidate<T> | null {
  const ordered = sortReadingOrder(candidates);
  return ordered[0] ?? null;
}

export function pickTabFocus<T>(
  current: FocusCandidate<T> | null,
  candidates: readonly FocusCandidate<T>[],
  backwards: boolean,
): FocusCandidate<T> | null {
  const ordered = sortReadingOrder(candidates);
  if (ordered.length === 0) return null;
  if (!current) {
    return backwards ? ordered[ordered.length - 1]! : ordered[0]!;
  }
  const idx = ordered.findIndex((c) => c.target === current.target);
  if (idx < 0) {
    return backwards ? ordered[ordered.length - 1]! : ordered[0]!;
  }
  const step = backwards ? -1 : 1;
  return ordered[(idx + step + ordered.length) % ordered.length]!;
}

function intervalGap(aMin: number, aMax: number, bMin: number, bMax: number): number {
  if (aMax < bMin) return bMin - aMax;
  if (bMax < aMin) return aMin - bMax;
  return 0;
}

function directionalMetrics(cur: FocusRect, cand: FocusRect, dir: NavDir): {
  primaryDist: number;
  primaryEdgeGap: number;
  crossDist: number;
  crossGap: number;
} {
  const curC = rectCenter(cur);
  const candC = rectCenter(cand);
  const dx = candC.x - curC.x;
  const dy = candC.y - curC.y;

  switch (dir) {
    case "right":
      return {
        primaryDist: dx,
        primaryEdgeGap: cand.x - (cur.x + cur.width),
        crossDist: Math.abs(dy),
        crossGap: intervalGap(cur.y, cur.y + cur.height, cand.y, cand.y + cand.height),
      };
    case "left":
      return {
        primaryDist: -dx,
        primaryEdgeGap: cur.x - (cand.x + cand.width),
        crossDist: Math.abs(dy),
        crossGap: intervalGap(cur.y, cur.y + cur.height, cand.y, cand.y + cand.height),
      };
    case "down":
      return {
        primaryDist: dy,
        primaryEdgeGap: cand.y - (cur.y + cur.height),
        crossDist: Math.abs(dx),
        crossGap: intervalGap(cur.x, cur.x + cur.width, cand.x, cand.x + cand.width),
      };
    case "up":
      return {
        primaryDist: -dy,
        primaryEdgeGap: cur.y - (cand.y + cand.height),
        crossDist: Math.abs(dx),
        crossGap: intervalGap(cur.x, cur.x + cur.width, cand.x, cand.x + cand.width),
      };
  }
}

export function pickNextFocus<T>(
  current: FocusCandidate<T>,
  candidates: readonly FocusCandidate<T>[],
  dir: NavDir,
): FocusCandidate<T> | null {
  let best: FocusCandidate<T> | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const cand of candidates) {
    if (cand.target === current.target) continue;
    const m = directionalMetrics(current.rect, cand.rect, dir);
    if (m.primaryDist <= 2) continue;

    // Require candidates outside the swept cross-axis strip to lie within a
    // generous directional cone so slightly-jittered neighbors below/above
    // don't hijack Left/Right navigation (and vice-versa).
    if (m.crossGap > 0 && m.primaryDist < m.crossGap * 0.55 && m.primaryDist < m.crossDist * 0.45) {
      continue;
    }

    const score =
      Math.max(0, m.primaryEdgeGap) +
      0.35 * m.primaryDist +
      2.5 * m.crossGap +
      0.6 * m.crossDist;

    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  return best;
}
