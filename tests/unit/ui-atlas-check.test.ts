// Vitest executes this behavioral check in Node, while the browser app's
// TypeScript config deliberately does not expose Node types.
// @ts-expect-error -- test-host builtin without project-wide Node types
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
// @ts-expect-error -- test-host builtin without project-wide Node types
import { tmpdir } from "node:os";
// @ts-expect-error -- test-host builtin without project-wide Node types
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PNG, type DecodedPng } from "pngjs";
import sharp from "sharp";
// @ts-expect-error -- production checker is intentionally plain Node ESM
import { compareAtlasDirectories } from "../../scripts/check-ui-atlas-fresh.mjs";
// @ts-expect-error -- production checker is intentionally plain Node ESM
import { compareTrainAtlas } from "../../scripts/check-train-atlas-fresh.mjs";

const fixtures: string[] = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    rmSync(fixture, { recursive: true, force: true });
  }
});

function fixtureDirs(): { generated: string; committed: string } {
  const root = mkdtempSync(join(tmpdir(), "ibeetkidz-atlas-check-"));
  fixtures.push(root);
  const generated = join(root, "generated");
  const committed = join(root, "committed");
  mkdirSync(generated);
  mkdirSync(committed);
  return { generated, committed };
}

function png(
  color: readonly [number, number, number, number],
  deflateLevel: number,
  width = 1,
  height = 1,
): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let offset = 0; offset < data.length; offset += 4) {
    data.set(color, offset);
  }
  const image: DecodedPng = {
    width,
    height,
    data,
  };
  return PNG.sync.write(image, { deflateLevel });
}

async function webp(
  color: readonly [number, number, number, number],
  effort: number,
  width = 1,
  height = 1,
): Promise<Uint8Array> {
  const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => color[i % 4] ?? 0);
  return sharp(data, { raw: { width, height, channels: 4 } })
    .webp({ lossless: true, effort })
    .toBuffer();
}

async function writeTrainAtlas(
  dir: string,
  color: readonly [number, number, number, number],
  options: {
    readonly effort?: number;
    readonly height?: number;
    readonly json?: string;
    readonly width?: number;
  } = {},
): Promise<void> {
  writeFileSync(join(dir, "train.json"), options.json ?? "{\"frames\":{}}\n");
  writeFileSync(
    join(dir, "train.webp"),
    await webp(color, options.effort ?? 4, options.width, options.height),
  );
}

function writeAtlas(
  dir: string,
  color: readonly [number, number, number, number],
  options: { readonly deflateLevel?: number; readonly json?: string } = {},
): void {
  writeFileSync(join(dir, "ui-atlas.json"), options.json ?? "{\"textures\":[]}\n");
  writeFileSync(join(dir, "ui-atlas-0.png"), png(color, options.deflateLevel ?? 6));
}

describe("UI-atlas semantic freshness checker", () => {
  it("accepts different PNG encodings with identical color model and pixels", async () => {
    const dirs = fixtureDirs();
    writeAtlas(dirs.generated, [10, 20, 30, 255], { deflateLevel: 0 });
    writeAtlas(dirs.committed, [10, 20, 30, 255], { deflateLevel: 9 });

    await expect(compareAtlasDirectories(dirs.generated, dirs.committed)).resolves.toBeUndefined();
  });

  it("rejects a decoded-pixel mismatch", async () => {
    const dirs = fixtureDirs();
    writeAtlas(dirs.generated, [10, 20, 30, 255]);
    writeAtlas(dirs.committed, [11, 20, 30, 255]);

    await expect(compareAtlasDirectories(dirs.generated, dirs.committed)).rejects.toThrow(
      "ui-atlas-0.png decoded pixels differ",
    );
  });

  it("rejects deterministic JSON drift", async () => {
    const dirs = fixtureDirs();
    writeAtlas(dirs.generated, [10, 20, 30, 255]);
    writeAtlas(dirs.committed, [10, 20, 30, 255], { json: "{\"textures\":[1]}\n" });

    await expect(compareAtlasDirectories(dirs.generated, dirs.committed)).rejects.toThrow(
      "ui-atlas.json differs",
    );
  });

  it("rejects an extra committed atlas page", async () => {
    const dirs = fixtureDirs();
    writeAtlas(dirs.generated, [10, 20, 30, 255]);
    writeAtlas(dirs.committed, [10, 20, 30, 255]);
    writeFileSync(join(dirs.committed, "ui-atlas-1.png"), png([10, 20, 30, 255], 6));

    await expect(compareAtlasDirectories(dirs.generated, dirs.committed)).rejects.toThrow(
      "ui-atlas page set differs",
    );
  });
});

describe("train-atlas semantic freshness checker", () => {
  it("accepts different lossless WebP encodings with identical dimensions and pixels", async () => {
    const dirs = fixtureDirs();
    await writeTrainAtlas(dirs.generated, [10, 20, 30, 255], { effort: 0 });
    await writeTrainAtlas(dirs.committed, [10, 20, 30, 255], { effort: 6 });

    await expect(compareTrainAtlas(dirs.generated, dirs.committed)).resolves.toBeUndefined();
  });

  it("rejects a decoded-pixel mismatch", async () => {
    const dirs = fixtureDirs();
    await writeTrainAtlas(dirs.generated, [10, 20, 30, 255]);
    await writeTrainAtlas(dirs.committed, [11, 20, 30, 255]);

    await expect(compareTrainAtlas(dirs.generated, dirs.committed)).rejects.toThrow(
      "train.webp decoded pixels differ",
    );
  });

  it("rejects deterministic JSON drift", async () => {
    const dirs = fixtureDirs();
    await writeTrainAtlas(dirs.generated, [10, 20, 30, 255]);
    await writeTrainAtlas(dirs.committed, [10, 20, 30, 255], { json: "{\"frames\":{\"drift\":{}}}\n" });

    await expect(compareTrainAtlas(dirs.generated, dirs.committed)).rejects.toThrow(
      "train.json differs",
    );
  });

  it("rejects image dimensions that differ", async () => {
    const dirs = fixtureDirs();
    await writeTrainAtlas(dirs.generated, [10, 20, 30, 255]);
    await writeTrainAtlas(dirs.committed, [10, 20, 30, 255], { width: 2 });

    await expect(compareTrainAtlas(dirs.generated, dirs.committed)).rejects.toThrow(
      "train.webp dimensions or color model differ",
    );
  });
});
