import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { readFile, rename, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { packCards } from "./pack-cards.ts";
import type { Plugin } from "vite";
import { computeAlphaContentBox, computeCropRectAndOrigin } from "../src/game/alpha-bounds.ts";

/** Keep a transparent texel around painted car art while preserving original canvas center. */
async function cropOpenCar(original: Buffer) {
  const { data, info: { width, height } } = await sharp(original)
    .extractChannel("alpha").raw().toBuffer({ resolveWithObject: true });
  const crop = computeCropRectAndOrigin(data, width, height, 1);
  const bytes = await sharp(original)
    .extract({ left: crop.left, top: crop.top, width: crop.width, height: crop.height })
    .png()
    .toBuffer();
  return { bytes, origin: crop.origin };
}

/** Measure Track sprite opaque content box at build time to avoid runtime readbacks. */
async function measureAlphaBox(original: Buffer) {
  const { data, info: { width, height } } = await sharp(original)
    .extractChannel("alpha").raw().toBuffer({ resolveWithObject: true });
  return computeAlphaContentBox(data, width, height, 40);
}

/** Keep PNG masters available to the art tools. Both release bases ship only
 * the smaller encoding, addressed by the hash of the actual emitted bytes. */
export function runtimeArtwork(): Plugin {
  return {
    name: "ibeetkidz-runtime-artwork",
    apply: "build",
    enforce: "pre",
    // The public atlas is already packed. Give its emitted pages content URLs
    // so Workbox and Phaser can share the browser's first-install download.
    async writeBundle({ dir }) {
      if (!dir) throw new Error("Atlas pages require a build output directory");
      const sheets = join(dir, "assets/spritesheets");
      const manifest = join(sheets, "ui-atlas.json");
      const atlas = JSON.parse(await readFile(manifest, "utf8"));
      for (const page of atlas.textures) {
        const source = join(sheets, page.image);
        const { bytes, pairs } = await packCards(await readFile(source), page.frames);
        if (pairs.length) {
          page.derivedCards = pairs;
          await writeFile(source, bytes);
        }
        const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 8);
        page.image = page.image.replace(/\.webp$/, `-${hash}.webp`);
        await rename(source, join(sheets, page.image));
      }
      await writeFile(manifest, JSON.stringify(atlas));
    },
    async load(id) {
      if (!id.endsWith(".png?url") || !id.includes("/src/assets/")) return;
      const path = id.slice(0, -4);
      this.addWatchFile(path);
      const original = await readFile(path);
      const croppedCar = /\/car-open-[^/]+\.png$/.test(path) ? await cropOpenCar(original) : undefined;
      const contentBox = /\/sprites\/track3\/(?:btn-|beat-lantern)[^/]*\.png$/.test(path)
        ? await measureAlphaBox(original)
        : undefined;
      const png = croppedCar?.bytes ?? original;
      const webp = await sharp(png).webp({ lossless: true, quality: 100, effort: 6 }).toBuffer();
      const useWebp = webp.length < png.length;
      const ref = this.emitFile({
        type: "asset",
        name: basename(path, ".png") + (useWebp ? ".webp" : ".png"),
        source: useWebp ? webp : png,
      });
      const exports = [
        croppedCar ? `export const origin = ${JSON.stringify(croppedCar.origin)};` : "",
        contentBox ? `export const contentBox = ${JSON.stringify(contentBox)};` : "",
      ].filter(Boolean).join("");
      return `export default import.meta.ROLLUP_FILE_URL_${ref};${exports}`;
    },
  };
}
