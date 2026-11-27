import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";

function atlasPages(dir) {
  return readdirSync(dir)
    .filter((name) => /^ui-atlas-\d+\.(?:webp|png)$/.test(name))
    .sort((left, right) => left.localeCompare(right));
}

export async function compareAtlasDirectories(generatedDir, committedDir) {
  const generatedJson = readFileSync(join(generatedDir, "ui-atlas.json"));
  const committedJson = readFileSync(join(committedDir, "ui-atlas.json"));
  if (!generatedJson.equals(committedJson)) {
    throw new Error("ui-atlas.json differs from the deterministic generator output");
  }

  const generatedPages = atlasPages(generatedDir);
  const committedPages = atlasPages(committedDir);
  if (generatedPages.join("\n") !== committedPages.join("\n")) {
    throw new Error(
      `ui-atlas page set differs: generated [${generatedPages.join(", ")}], ` +
      `committed [${committedPages.join(", ")}]`,
    );
  }

  for (const name of generatedPages) {
    const [generated, committed] = await Promise.all([generatedDir, committedDir].map(
      (dir) => sharp(join(dir, name)).raw().toBuffer({ resolveWithObject: true }),
    ));
    const generatedModel = JSON.stringify(generated.info);
    const committedModel = JSON.stringify(committed.info);
    if (generatedModel !== committedModel) {
      throw new Error(`${name} dimensions or color model differ: ${generatedModel} != ${committedModel}`);
    }
    if (!generated.data.equals(committed.data)) {
      throw new Error(`${name} decoded pixels differ from the generator output`);
    }
  }
}

export async function checkUiAtlas({
  builder = "scripts/build_ui_atlas.py",
  committedDir = "public/assets/spritesheets",
} = {}) {
  const generatedDir = mkdtempSync(join(tmpdir(), "ibeetkidz-ui-atlas-"));
  try {
    const result = spawnSync(
      "python3",
      [builder, "--output-dir", generatedDir],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    if (result.status !== 0) {
      throw new Error(
        `ui-atlas generator failed (${result.status ?? "signal"}):\n${result.stderr || result.stdout}`,
      );
    }
    await compareAtlasDirectories(generatedDir, committedDir);
  } finally {
    rmSync(generatedDir, { recursive: true, force: true });
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invokedPath === import.meta.url) {
  try {
    await checkUiAtlas();
    console.log("ok: committed ui atlas matches generated JSON and decoded pixels");
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    console.error("regenerate with: python3 scripts/build_ui_atlas.py");
    process.exitCode = 1;
  }
}
