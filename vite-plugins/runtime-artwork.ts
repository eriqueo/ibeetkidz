import { basename } from "node:path";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import type { Plugin } from "vite";

/** Keep a transparent texel around the painted foreground for edge sampling. */
async function cropCarFront(original: Buffer) {
  const { data, info: { width, height } } = await sharp(original)
    .extractChannel("alpha").raw().toBuffer({ resolveWithObject: true });
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[y * width + x]) continue;
      left = Math.min(x, left);
      right = Math.max(x, right);
      top = Math.min(y, top);
      bottom = Math.max(y, bottom);
    }
  }
  if (right < 0) throw new Error("Workshop car foreground has no visible pixels");
  left = Math.max(0, left - 1);
  top = Math.max(0, top - 1);
  const rect = { left, top, width: Math.min(width, right + 2) - left, height: Math.min(height, bottom + 2) - top };
  const bytes = await sharp(original).extract(rect).png().toBuffer();
  return { bytes, origin: [(width / 2 - left) / rect.width, (height / 2 - top) / rect.height] };
}

/** Keep PNG masters available to the art tools. Both release bases ship only
 * the smaller encoding, addressed by the hash of the actual emitted bytes. */
export function runtimeArtwork(): Plugin {
  return {
    name: "ibeetkidz-runtime-artwork",
    apply: "build",
    enforce: "pre",
    async load(id) {
      if (!id.endsWith(".png?url") || !id.includes("/src/assets/")) return;
      const path = id.slice(0, -4);
      this.addWatchFile(path);
      const original = await readFile(path);
      const front = /\/car-open-[^/]+-front\.png$/.test(path) ? await cropCarFront(original) : undefined;
      const png = front?.bytes ?? original;
      const webp = await sharp(png).webp({ lossless: true }).toBuffer();
      const useWebp = webp.length < png.length;
      const ref = this.emitFile({
        type: "asset",
        name: basename(path, ".png") + (useWebp ? ".webp" : ".png"),
        source: useWebp ? webp : png,
      });
      const registration = front ? `export const origin = ${JSON.stringify(front.origin)};` : "";
      return `export default import.meta.ROLLUP_FILE_URL_${ref};${registration}`;
    },
  };
}
