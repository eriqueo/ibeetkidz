import { expect, test } from "@playwright/test";
import { emptyProject, reduce, serialize } from "../../src/core/project-state.ts";

test("a fresh visit with blocked storage warns once while edits keep trying to save", async ({ page }) => {
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    let attempts = 0;
    Object.assign(window, { storageWriteAttempts: () => attempts });
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("ibeetkidz:")) {
        attempts++;
        throw new DOMException("Storage denied", "SecurityError");
      }
      original.call(this, key, value);
    };
  });
  await page.goto("/");
  await page.getByRole("button", { name: /tap to start/i }).click();
  await expect(page.locator("#boot-gate")).toHaveCount(0);
  await expect(page.locator("#storage-notice")).toBeVisible();
  await page.locator("#storage-notice button").click();
  const before = await page.evaluate(() => (window as any).storageWriteAttempts());
  await page.evaluate(() => (window as any).__ibeetkidz_test__.dispatch({ type: "setTempo", bpm: 137 }));
  await expect.poll(() => page.evaluate(() => (window as any).storageWriteAttempts())).toBeGreaterThan(before);
  await expect(page.locator("#storage-notice")).toHaveCount(0);
});

test("the opt-in report names the actual failed operation and underlying browser error", async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("private content must not enter the report", "SecurityError");
    };
  });
  await page.goto("/?storagecheck");
  await page.getByRole("button", { name: /tap to start/i }).click();
  await expect(page.locator("#boot-gate")).toHaveCount(0);
  const report = page.locator("#storage-diagnostics");
  await expect(report).toContainText("probe-write: FAILED: SecurityError (18)");
  await expect(report).toContainText("list-projects: OK");
  await page.evaluate(() => (window as any).__ibeetkidz_test__.dispatch({ type: "setTempo", bpm: 138 }));
  await expect(report).toContainText("save-project: FAILED: StorageError (unavailable) → SecurityError (18)");
  await expect(report).not.toContainText("private content");
});

test("the opt-in report confirms a successful save on a fresh visit", async ({ page }) => {
  await page.goto("/?storagecheck");
  await page.getByRole("button", { name: /tap to start/i }).click();
  await expect(page.locator("#boot-gate")).toHaveCount(0);
  await page.evaluate(() => (window as any).__ibeetkidz_test__.dispatch({ type: "setTempo", bpm: 139 }));
  await expect(page.locator("#storage-diagnostics")).toContainText("save-project: OK");
  await expect(page.locator("#storage-notice")).toHaveCount(0);
});

test("START restores an editable song when IndexedDB never opens", async ({ page }) => {
  let song = reduce(emptyProject("saved-song"), { type: "setTempo", bpm: 139 });
  const clipIds = ["voice-one", "voice-two"];
  for (const id of clipIds) {
    song = reduce(song, {
      type: "addClip",
      clip: {
        id,
        source: { kind: "recording", bufferId: id },
        effects: [],
        color: "#ffffff",
        label: id,
      },
    });
  }
  await page.addInitScript((json) => {
    localStorage.setItem("ibeetkidz:projects", JSON.stringify({
      "saved-song": { name: "My Beat", savedAt: 1, json },
    }));
    Object.defineProperty(indexedDB, "open", { value: () => ({}) });
  }, serialize(song));

  await page.goto("/?storagecheck");
  await page.getByRole("button", { name: /tap to start/i }).click();
  await expect(page.locator("#boot-gate")).toHaveCount(0, { timeout: 9_000 });
  await expect(page.getByText("Your song is still here, though some voice clips may be quiet.")).toBeVisible();
  const loaded = await page.evaluate(() => window.__ibeetkidz_test__?.getProject());
  expect(loaded?.tempoBpm).toBe(139);
  expect(Object.keys(loaded?.clips ?? {})).toEqual(clipIds);

  await page.evaluate(() => window.__ibeetkidz_test__?.dispatch({ type: "setTempo", bpm: 140 }));
  await expect.poll(() => page.evaluate(() => {
    const index = JSON.parse(localStorage.getItem("ibeetkidz:projects")!);
    const saved = JSON.parse(index["saved-song"].json);
    return { tempo: saved.tempoBpm, clips: Object.keys(saved.clips) };
  })).toEqual({ tempo: 140, clips: clipIds });
});
