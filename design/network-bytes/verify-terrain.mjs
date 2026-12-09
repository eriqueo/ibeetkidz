// node verify-terrain.mjs ORIGINAL_DIST FINAL_DIST [FINAL_TUNNEL_PNG]
/* global document, window, requestAnimationFrame */
import assert from "node:assert/strict";
import { log } from "node:console";
import { resolve } from "node:path";
import { argv, env } from "node:process";
import { chromium } from "playwright";
import { preview } from "vite";
import { namedPhaserPoint } from "../../tests/e2e/phaser-pixels.ts";

const browser = await chromium.launch({
  executablePath: env.CHROME,
  args: ["--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"],
});

async function verify(dist, mirrored) {
  const server = await preview({
    configFile: false, logLevel: "silent", build: { outDir: resolve(dist) },
    preview: { host: "127.0.0.1", port: 0 },
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto("http://127.0.0.1:" + server.httpServer.address().port);
    // Observe actual built scenes. The test-only event bridge is stripped
    // from production. Use the existing canvas input helper for every action.
    await page.evaluate(async () => {
      const vendor = document.querySelector('link[href*="vendor-phaser"]').href;
      const Phaser = Object.values(await import(vendor)).find(value => value.Scenes?.Systems);
      const proto = Phaser.Scenes.Systems.prototype;
      const start = proto.start;
      proto.start = function (...args) {
        window.__ibeetkidz_test__ = { getScene: () => this.scene };
        return start.apply(this, args);
      };
    });
    await page.getByRole("button", { name: /tap to start/i }).click({ force: true });
    const hold = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const click = async (x, y) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await hold();
      await page.mouse.up();
    };
    const button = async name => {
      const p = await namedPhaserPoint(page, name);
      await click(p.x, p.y);
    };
    const sceneIs = key => page.waitForFunction(expected => window.__ibeetkidz_test__?.getScene()?.scene.key === expected
      && window.__ibeetkidz_test__.getScene().sys.isActive(), key);
    await sceneIs("MapScene");
    await click(1000, 335);
    await sceneIs("TrackV3Scene");
    await button("track-mode:bridge");
    await page.waitForFunction(() => window.__ibeetkidz_test__.getScene().debugState().bridge.visiblePiers > 1);
    assert.deepEqual(await page.evaluate(() => {
      const s = window.__ibeetkidz_test__.getScene();
      return [s.bridgeBankLeft.flipX, s.bridgeBankRight.flipX];
    }), [false, mirrored]);
    await button("track-mode:tunnel");
    const phase = expected => page.waitForFunction(value =>
      window.__ibeetkidz_test__.getScene().debugState().tunnel.phase === value, expected, { timeout: 30000 });
    await phase("entering");
    assert.equal(await page.evaluate(() => window.__ibeetkidz_test__.getScene().tunnelMouth.flipX), false);
    await phase("inside");
    const full = await page.evaluate(() => window.__ibeetkidz_test__.getScene().debugState().tunnel);
    assert.equal(full.daylightWidth, 0);
    assert(full.enclosureWidth > 0 && full.visibleLamps > 0);
    if (mirrored && argv[4]) await page.screenshot({ path: argv[4] });
    await button("track-mode:tunnel");
    await phase("exiting");
    assert.equal(await page.evaluate(() => window.__ibeetkidz_test__.getScene().tunnelMouth.flipX), mirrored);
    await phase("off");
    assert.deepEqual(errors, []);
    log(mirrored ? "Final" : "Original", "bridge piers, both bank orientations, tunnel entry, interior, exit and daylight passed");
  } finally {
    await page.close();
    await server.close();
  }
}

try {
  const [original, final] = argv.slice(2);
  assert(original && final);
  await verify(original, false);
  await verify(final, true);
} finally {
  await browser.close();
}
