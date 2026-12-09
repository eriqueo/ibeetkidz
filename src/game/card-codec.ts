// The 512px house-style cards have an authored pressed treatment. The build
// uses this predictor only when it reproduces the actual pressed frame exactly.
export interface CardPair {
  idleX: number;
  idleY: number;
  pressedX: number;
  pressedY: number;
  width: number;
  height: number;
  trimX: number;
  trimY: number;
}

type Bytes = Uint8Array | Uint8ClampedArray;

/** The transport stores opaque idle RGB and its alpha in the pressed red
 * channel. Opaque colors survive native image decode and canvas readback
 * without the RGB rounding caused by an alpha premultiply/unpremultiply. */
export function unpackCard(idle: Bytes, pressed: Bytes, pair: CardPair): void {
  let i = 0;
  for (let y = pair.trimY; y < pair.trimY + pair.height; y++) {
    for (let x = pair.trimX; x < pair.trimX + pair.width; x++, i += 4) {
      const alpha = pressed[i]!;
      idle[i + 3] = alpha;
      if (x >= 98 && x <= 414 && y >= 450 && y <= 452) {
        pressed[i] = 118;
        pressed[i + 1] = 77;
        pressed[i + 2] = 21;
        pressed[i + 3] = 255;
        continue;
      }
      const inset = x >= 78 && x <= 433 && y >= 94 && y <= 374;
      const weight = alpha * 183;
      const denominator = 255 * 72 + weight;
      for (let channel = 0; channel < 3; channel++) {
        const color = idle[i + channel]!;
        const dark = alpha ? Math.floor(color * 62 / 100) : color;
        const shade = channel === 0 ? 43 : channel === 1 ? 36 : 64;
        pressed[i + channel] = inset ? Math.round((dark * weight + shade * 255 * 72) / denominator) : dark;
      }
      pressed[i + 3] = inset ? Math.round(denominator / 255) : alpha;
    }
  }
}
