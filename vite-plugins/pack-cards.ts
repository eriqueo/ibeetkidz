import sharp from "sharp";
import { unpackCard, type CardPair } from "../src/game/card-codec.ts";

interface Frame {
  filename: string;
  frame: { x: number; y: number; w: number; h: number };
  spriteSourceSize: { x: number; y: number };
  sourceSize: { w: number; h: number };
}

export async function packCards(source: Buffer, frames: Frame[]) {
  const pairs: CardPair[] = [];
  const candidates = frames.flatMap(pressed => {
    if (!pressed.filename.endsWith("-pressed") || pressed.sourceSize.w !== 512 || pressed.sourceSize.h !== 512) return [];
    const idle = frames.find(f => f.filename === pressed.filename.replace(/-pressed$/, "-idle"));
    if (!idle || idle.frame.w !== pressed.frame.w || idle.frame.h !== pressed.frame.h ||
      idle.spriteSourceSize.x !== pressed.spriteSourceSize.x || idle.spriteSourceSize.y !== pressed.spriteSourceSize.y) return [];
    return [{ idle, pressed }];
  });
  if (!candidates.length) return { bytes: source, pairs };
  const { data, info } = await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const stride = info.width * 4;
  for (const { idle, pressed } of candidates) {
    const { w, h } = idle.frame;
    const pair: CardPair = {
      idleX: idle.frame.x, idleY: idle.frame.y, pressedX: pressed.frame.x, pressedY: pressed.frame.y,
      width: w, height: h, trimX: idle.spriteSourceSize.x, trimY: idle.spriteSourceSize.y,
    };
    const original = Buffer.alloc(w * h * 4);
    const target = Buffer.alloc(original.length);
    for (let row = 0; row < h; row++) {
      const a = (idle.frame.y + row) * stride + idle.frame.x * 4;
      const b = (pressed.frame.y + row) * stride + pressed.frame.x * 4;
      data.copy(original, row * w * 4, a, a + w * 4);
      data.copy(target, row * w * 4, b, b + w * 4);
    }
    const prediction = Buffer.alloc(original.length);
    for (let i = 0; i < original.length; i += 4) prediction[i] = original[i + 3]!;
    unpackCard(original, prediction, pair);
    if (!prediction.equals(target)) continue;
    pairs.push(pair);
    for (let row = 0; row < h; row++) {
      let a = (idle.frame.y + row) * stride + idle.frame.x * 4;
      let b = (pressed.frame.y + row) * stride + pressed.frame.x * 4;
      for (let x = 0; x < w; x++, a += 4, b += 4) {
        data[b] = data[a + 3]!;
        data[b + 1] = data[b + 2] = 0;
        data[b + 3] = data[a + 3] = 255;
      }
    }
  }
  if (!pairs.length) return { bytes: source, pairs };
  const bytes = await sharp(data, { raw: info }).webp({ lossless: true, quality: 100, effort: 6 }).toBuffer();
  return bytes.length < source.length ? { bytes, pairs } : { bytes: source, pairs: [] };
}
