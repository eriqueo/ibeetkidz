// Run with CHROME=/path/to/chromium node scripts/measure-wire.mjs DIST LABEL
/* global window, requestAnimationFrame */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { chromium } from "playwright";

const [root, label, diagnostic] = process.argv.slice(2);
assert(root && label, "Usage: measure-wire.mjs DIST LABEL");
assert(!diagnostic || diagnostic === "--stage-install", "Unknown diagnostic");
const mime = {
  js: "application/javascript", css: "text/css", html: "text/html", json: "application/json",
  webmanifest: "application/manifest+json", png: "image/png", webp: "image/webp",
  ico: "image/x-icon", txt: "text/plain", svg: "image/svg+xml",
};
const gzip = new Set(["js", "css", "html", "json", "txt", "webmanifest", "svg"]);
const files = new Map();
let hits = [];
const errors = [];
let pending = 0;

// The origin observes worker installation as well as foreground requests. A
// cache hit never reaches this socket. No packet, TLS or loopback overhead.
const server = http.createServer((req, res) => {
  const name = new URL(req.url, "http://localhost").pathname.slice(1) || "index.html";
  const file = path.resolve(root, name);
  if (req.method !== "GET" || !file.startsWith(path.resolve(root) + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    errors.push("Unexpected origin request");
    res.writeHead(404).end();
    return;
  }
  const ext = path.extname(name).slice(1);
  if (!files.has(name)) {
    const raw = fs.readFileSync(file);
    files.set(name, gzip.has(ext) ? gzipSync(raw) : raw);
  }
  const body = files.get(name);
  res.writeHead(200, {
    "Content-Length": body.length,
    "Content-Type": mime[ext] || "application/octet-stream",
    "Cache-Control": "public, max-age=600",
    ...(gzip.has(ext) ? { "Content-Encoding": "gzip" } : {}),
  });
  const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    lines.push(req.rawHeaders[i] + ": " + req.rawHeaders[i + 1]);
  }
  const up = Buffer.byteLength(lines.join("\r\n") + "\r\n\r\n", "latin1");
  const socket = req.socket;
  const before = socket.bytesWritten;
  pending++;
  res.end(body, () => {
    hits.push({ name, up, down: socket.bytesWritten - before });
    pending--;
  });
});

async function tap(page, x, y) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.evaluate(() => new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }));
  await page.mouse.up();
}

async function exercise(context, origin, journey) {
  let saved;
  for (const visit of ["cold", "warm"]) {
    hits = [];
    const page = await context.newPage();
    let foreground;
    if (diagnostic && visit === "cold") {
      // A separate diagnostic. Let the ordinary app boot timeout expire,
      // complete the same action, then release registration and count the
      // entire offline install on the same context and origin socket.
      await page.addInitScript(() => {
        const worker = navigator.serviceWorker;
        const register = worker.register.bind(worker);
        worker.register = (...args) => new Promise((resolve, reject) => {
          window.__finishInstall = () => register(...args).then(resolve, reject);
        });
      });
    }
    page.on("websocket", () => errors.push("Unmetered WebSocket"));
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin + "/?storagecheck&audiodiag");
    await page.getByRole("button", { name: /tap to start/i }).click({ force: true });
    await page.locator("canvas").first().waitFor();
    await page.waitForTimeout(1500);
    if (journey === "workshop") {
      const tempo = () => page.evaluate(() => window.__ibeetkidz_storagecheck__.tempo());
      if (visit === "warm") assert.equal(await tempo(), saved);
      await tap(page, 245, 300);
      await page.waitForTimeout(1800);
      const before = await tempo();
      await tap(page, 1130, 642);
      await page.waitForFunction(b => window.__ibeetkidz_storagecheck__.tempo() > b, before, { timeout: 5000 });
      saved = await tempo();
    } else if (journey === "yard") {
      await tap(page, 675, 305);
      await page.waitForTimeout(2000);
      await tap(page, 500, 640);
      await page.waitForFunction(expected => {
        const entry = Object.values(JSON.parse(localStorage.getItem("ibeetkidz:projects") ?? "{}"))[0];
        return entry && JSON.parse(entry.json).train.length === expected;
      }, visit === "cold" ? 2 : 3, { timeout: 10000 });
    } else if (journey === "export") {
      await tap(page, 1000, 335);
      await page.waitForTimeout(2000);
      await tap(page, 1036, 74);
      await page.waitForTimeout(7000);
      const download = page.waitForEvent("download", { timeout: 10000 });
      await tap(page, 640, 404);
      const wav = await download;
      assert.equal(wav.suggestedFilename(), "my-train-song.wav");
      const bytes = fs.readFileSync(await wav.path());
      assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
      assert.equal(bytes.toString("ascii", 8, 12), "WAVE");
      assert.equal(bytes.readUInt32LE(4) + 8, bytes.length);
      assert(bytes.length > 44100 && bytes.subarray(44).some(sample => sample !== 0));
    } else {
      await tap(page, 1000, 335);
      await page.waitForTimeout(2000);
      await tap(page, 636, 74);
      const transport = state => page.waitForFunction(
        expected => window.__ibeetkidz_audio__.diag().transportState === expected, state, { timeout: 5000 },
      );
      await transport("started");
      await page.waitForTimeout(1000);
      await tap(page, 636, 74);
      await transport("stopped");
    }
    if (diagnostic && visit === "cold") {
      await page.waitForTimeout(1500);
      assert.equal(pending, 0);
      foreground = hits.reduce((sum, hit) => sum + hit.up + hit.down, 0);
      await page.evaluate(() => window.__finishInstall());
    }
    await page.waitForFunction(async () => Boolean(await navigator.serviceWorker.ready), null, { timeout: 30000 });
    await page.waitForTimeout(1500);
    assert.equal(pending, 0);
    assert.deepEqual(errors, []);
    const total = hits.reduce((sum, hit) => sum + hit.up + hit.down, 0);
    console.log(JSON.stringify({ label, journey, visit, hits, total, foreground }));
    await page.close();
  }
}

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  args: ["--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"],
});
try {
  for (const journey of ["workshop", "track", "yard", "export"]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    context.on("request", req => {
      if (/^https?:/.test(req.url()) && new URL(req.url()).origin !== origin) errors.push("Unmetered external request");
    });
    context.on("requestfailed", req => {
      if (/^https?:/.test(req.url())) errors.push(req.failure()?.errorText ?? "Failed HTTP request");
    });
    await exercise(context, origin, journey);
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}
