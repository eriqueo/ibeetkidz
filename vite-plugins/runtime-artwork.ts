import { basename } from "node:path";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import type { Plugin } from "vite";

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
      const webp = await sharp(original).webp({ lossless: true }).toBuffer();
      const useWebp = webp.length < original.length;
      const ref = this.emitFile({
        type: "asset",
        name: basename(path, ".png") + (useWebp ? ".webp" : ".png"),
        source: useWebp ? webp : original,
      });
      return `export default import.meta.ROLLUP_FILE_URL_${ref};`;
    },
  };
}
