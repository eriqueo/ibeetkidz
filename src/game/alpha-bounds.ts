/** Normalized opaque-content box within a sprite's own canvas, `[x0, y0, x1, y1]`. */
export type AlphaContentBox = readonly [number, number, number, number];

/** Tight cropped source rectangle (`pad` transparent border) and center-preserving origin. */
export interface CropRectAndOrigin {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly origin: readonly [number, number];
}

/** Measure normalized bounds above `threshold` alpha; returns `[0, 0, 1, 1]` when blank. */
export function computeAlphaContentBox(
  alpha: Uint8Array,
  width: number,
  height: number,
  threshold = 40,
): AlphaContentBox {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if ((alpha[row + x] ?? 0) <= threshold) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? [0, 0, 1, 1] : [x0 / width, y0 / height, (x1 + 1) / width, (y1 + 1) / height];
}

/** Crop empty borders around `alpha > 0` while preserving original canvas center via `origin`. */
export function computeCropRectAndOrigin(
  alpha: Uint8Array,
  width: number,
  height: number,
  pad = 1,
): CropRectAndOrigin {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (!(alpha[row + x] ?? 0)) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) throw new Error("Artwork has no visible pixels");
  const left = Math.max(0, x0 - pad);
  const top = Math.max(0, y0 - pad);
  const cropW = Math.min(width, x1 + 1 + pad) - left;
  const cropH = Math.min(height, y1 + 1 + pad) - top;
  return {
    left,
    top,
    width: cropW,
    height: cropH,
    origin: [(width / 2 - left) / cropW, (height / 2 - top) / cropH],
  };
}
