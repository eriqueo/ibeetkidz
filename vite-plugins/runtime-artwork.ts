import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { readFile, rename, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { packCards } from "./pack-cards.ts";
import { TUNNEL_CAP, TUNNEL_ROCK, TUNNEL_VISIBLE_HEIGHT, TUNNEL_WALL_HEIGHT } from "../src/game/track/tunnel-art.ts";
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

/** TileSprite keeps its original repeat period. Preserve both wrap edges and
 * two filter texels beside every sampled band, even when the GPU resamples an
 * NPOT tile into a power-of-two backing texture. */
async function tunnelBands(original: Buffer, roof: boolean) {
  const { data, info } = await sharp(original).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const bands = roof ? [TUNNEL_CAP, TUNNEL_ROCK] : [
    { sourceY: TUNNEL_WALL_HEIGHT - TUNNEL_VISIBLE_HEIGHT, height: TUNNEL_VISIBLE_HEIGHT },
  ];
  if (info.height !== (roof ? TUNNEL_ROCK.sourceY + TUNNEL_ROCK.height : TUNNEL_WALL_HEIGHT)) return original;
  const stride = info.width * info.channels;
  for (let y = 2; y < info.height - 2; y++) {
    if (bands.every(band => y < band.sourceY - 2 || y >= band.sourceY + band.height + 2)) {
      data.fill(0, y * stride, (y + 1) * stride);
    }
  }
  return sharp(data, { raw: info }).png().toBuffer();
}

/** On these scenery layers the native near-lossless encoder can save bytes
 * with at most one 8-bit RGB level of error. Verify every texel, including
 * alpha, before accepting an encoding of current or future artwork. */
async function sceneryEncoding(png: Buffer, lossless: Buffer): Promise<Buffer> {
  const candidate = await sharp(png).webp({ nearLossless: true, quality: 80, effort: 5 }).toBuffer();
  if (candidate.length >= lossless.length) return lossless;
  const [source, decoded] = await Promise.all([png, candidate].map(
    image => sharp(image).ensureAlpha().raw().toBuffer(),
  ));
  if (source.length !== decoded.length) return lossless;
  for (let i = 0; i < source.length; i += 4) {
    if (decoded[i + 3] !== source[i + 3]) return lossless;
    if (!source[i + 3]) continue;
    for (let c = i; c < i + 3; c++) {
      if (Math.abs(source[c]! - decoded[c]!) > 1) return lossless;
    }
  }
  return candidate;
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
      if (/\/track3\/(?:tunnel-mouth|bridge-far-bank)-right\.png$/.test(path)) {
        const left = path.replace(/-right\.png$/, "-left.png");
        this.addWatchFile(left);
        const leftSource = await readFile(left).catch(error => {
          if (error.code === "ENOENT") return undefined;
          throw error;
        });
        if (leftSource) {
          const [a, b] = await Promise.all([sharp(leftSource).flop(), sharp(original)].map(
            image => image.ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
          ));
          if (a.info.width === b.info.width && a.info.height === b.info.height && a.data.equals(b.data)) {
            return `export { default } from ${JSON.stringify("./" + basename(left) + "?url")}; export const mirrored = true;`;
          }
        }
      }
      const croppedCar = /\/car-open-[^/]+\.png$/.test(path) ? await cropOpenCar(original) : undefined;
      const contentBox = /\/sprites\/track3\/(?:btn-|beat-lantern)[^/]*\.png$/.test(path)
        ? await measureAlphaBox(original)
        : undefined;
      const png = /\/track3\/tunnel-(?:wall|roof)\.png$/.test(path)
        ? await tunnelBands(original, path.endsWith("/tunnel-roof.png"))
        : croppedCar?.bytes ?? original;
      const lossless = await sharp(png).webp({ lossless: true, quality: 100, effort: 6 }).toBuffer();
      const scenery = /\/(?:track3\/(?:tunnel-(?:floor|wall|roof)|ground|bridge-deck-tile)|cars\/car-open-flatcar)\.png$/.test(path);
      const webp = scenery ? await sceneryEncoding(png, lossless) : lossless;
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
