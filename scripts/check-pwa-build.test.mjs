import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, before, after } from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("check-pwa-build.mjs", import.meta.url));
const builds = ["dist", "dist-gh"];
const scratch = mkdtempSync(join(tmpdir(), "ibeetkidz-pwa-"));

before(() => {
  for (const path of [...builds, "THIRD_PARTY_NOTICES.txt", "legal"]) {
    cpSync(path, join(scratch, path), { recursive: true });
  }
});
after(() => rmSync(scratch, { force: true, recursive: true }));

function check(expectedError) {
  const result = spawnSync(process.execPath, [checker], { cwd: scratch, encoding: "utf8" });
  assert.ifError(result.error);
  if (expectedError) {
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.ok(result.stderr.includes(expectedError), result.stderr);
  } else {
    assert.equal(result.status, 0, result.stderr);
  }
}

test("accepts both original deploy artifacts", () => check());

for (const dir of builds) {
  for (const [sizes, purpose] of [
    ["64x64", "any"], ["192x192", "any"], ["512x512", "any"], ["512x512", "maskable"],
  ]) {
    test(`${dir} rejects missing ${sizes} ${purpose} icon`, (t) => {
      const path = join(scratch, dir, "manifest.webmanifest");
      const original = readFileSync(path, "utf8");
      t.after(() => writeFileSync(path, original));
      const manifest = JSON.parse(original);
      const before = manifest.icons.length;
      manifest.icons = manifest.icons.filter((icon) =>
        icon.sizes !== sizes || (icon.purpose ?? "any") !== purpose,
      );
      assert.equal(manifest.icons.length, before - 1);
      writeFileSync(path, JSON.stringify(manifest));
      check(`${dir} manifest is missing a ${sizes} ${purpose} icon`);
    });
  }

  test(`${dir} rejects a precache URL whose file is missing`, (t) => {
    const name = "apple-touch-icon-180x180.png";
    const path = join(scratch, dir, name);
    const backup = join(scratch, name);
    renameSync(path, backup);
    t.after(() => renameSync(backup, path));
    check(`${dir}/sw.js precaches a missing file: ${name}`);
  });
}
