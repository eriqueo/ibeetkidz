// Drives real iPad Safari (Xcode simulator) through the save path Eric hit:
// open ?storagecheck, tap START with a real touch, make one edit, reload, and
// record what the storage report and the save notice said at each step.
// Run by .github/workflows/ipad-storagecheck.yml; needs a booted simulator and
// an Appium server with the XCUITest driver on :4723.
// The functions passed to execute()/executeAsync() run inside Safari:
/* global window, document, location, indexedDB, isSecureContext */
import { remote } from "webdriverio";
import { mkdirSync, writeFileSync } from "node:fs";

const [, , udid, outDir, ...targets] = process.argv;
mkdirSync(outDir, { recursive: true });

// Starts in the page and leaves its answer on window.__ibkSimProbe; polled below.
const RAW_PROBE = () => {
  const done = (value) => { window.__ibkSimProbe = value; };
  const out = { origin: location.origin, ua: navigator.userAgent, secure: isSecureContext };
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    done(JSON.stringify(out));
  };
  try {
    localStorage.setItem("ibk-sim-probe", "1");
    out.localStorage = localStorage.getItem("ibk-sim-probe") === "1" ? "write+read OK" : "read mismatch";
    localStorage.removeItem("ibk-sim-probe");
  } catch (e) {
    out.localStorage = `FAILED ${e && e.name}`;
  }
  const timer = setTimeout(() => { out.indexedDB ??= "no answer in 8 s"; finish(); }, 8000);
  const end = (msg) => { out.indexedDB = msg; clearTimeout(timer); finish(); };
  try {
    const req = indexedDB.open("ibk-sim-probe", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("s");
    req.onerror = () => end(`open FAILED ${req.error && req.error.name}`);
    req.onsuccess = () => {
      const db = req.result;
      // Two separate writes: a Blob value, then the same bytes as an ArrayBuffer.
      const write = (label, value, next) => {
        try {
          const tx = db.transaction("s", "readwrite");
          tx.objectStore("s").put(value, label);
          tx.oncomplete = () => next(`${label} write committed OK`);
          tx.onabort = () => next(`${label} write FAILED ${tx.error && tx.error.name}`);
        } catch (e) {
          next(`${label} transaction threw ${e && e.name}`);
        }
      };
      write("Blob", new Blob([new Uint8Array(4096)], { type: "audio/mp4" }), (blobResult) => {
        write("bytes", new Uint8Array(4096).buffer, (bytesResult) => {
          db.close();
          indexedDB.deleteDatabase("ibk-sim-probe");
          end(`${blobResult}; ${bytesResult}`);
        });
      });
    };
  } catch (e) {
    end(`open threw ${e && e.name}`);
  }
};

const READ_PAGE = () => ({
  report: document.querySelector("#storage-diagnostics pre")?.textContent ?? "(no report panel)",
  notice: document.querySelector("#storage-notice")?.textContent ?? null,
  bootGate: !!document.querySelector("#boot-gate"),
  bootOops: document.querySelector("#boot-oops")?.textContent ?? null,
  hook: typeof window.__ibeetkidz_storagecheck__ === "object",
  tempo: window.__ibeetkidz_storagecheck__?.tempo?.() ?? null,
});

const results = [];
const browser = await remote({
  hostname: "127.0.0.1",
  port: 4723,
  logLevel: "warn",
  connectionRetryTimeout: 900_000,
  capabilities: {
    platformName: "iOS",
    browserName: "Safari",
    "appium:automationName": "XCUITest",
    "appium:udid": udid,
    "appium:nativeWebTap": true,
    "appium:wdaLaunchTimeout": 900_000,
    "appium:wdaConnectionTimeout": 900_000,
    "appium:newCommandTimeout": 600,
    "appium:safariIgnoreFraudWarning": true,
  },
});

async function shot(name) {
  try { await browser.saveScreenshot(`${outDir}/${name}.png`); } catch (e) { console.warn("screenshot", name, e.message); }
}

async function startGame(tag) {
  const button = await browser.$("#boot-button");
  await button.waitForDisplayed({ timeout: 60_000 });
  await shot(`${tag}-1-boot`);
  // nativeWebTap: a real touch, so audio may start. The simulator sometimes
  // drops a tap, so tap again while the gate is still up.
  for (let attempt = 1; ; attempt++) {
    await button.click();
    const started = await browser.waitUntil(async () => {
      const page = await browser.execute(READ_PAGE);
      return !page.bootGate || page.bootOops;
    }, { timeout: 20_000, interval: 500 }).catch(() => false);
    if (started) break;
    if (attempt === 3) throw new Error("START did not respond to 3 taps");
  }
  await browser.pause(1500);
  await shot(`${tag}-2-started`);
  return browser.execute(READ_PAGE);
}

// The first script on a cold page can land on a document that is then
// replaced (debugger attach, install reload), so re-run until it answers.
async function rawProbe() {
  for (let attempt = 1; ; attempt++) {
    await browser.execute(RAW_PROBE);
    const answered = await browser.waitUntil(
      () => browser.execute(() => typeof window.__ibkSimProbe === "string"),
      { timeout: 15_000 },
    ).catch(() => false);
    if (answered) break;
    if (attempt === 3) throw new Error("raw probe never answered in 3 tries");
  }
  return JSON.parse(await browser.execute(() => window.__ibkSimProbe));
}

// Best effort: open a Private Browsing tab through Safari's own UI (long-press
// the tab button, choose "New Private Tab") and repeat START + one edit there.
async function privatePass(base) {
  const out = {};
  try {
    await browser.switchContext("NATIVE_APP");
    writeFileSync(`${outDir}/safari-native-tree.xml`, await browser.getPageSource());
    const buttons = await browser.$$('-ios predicate string:type == "XCUIElementTypeButton" AND (label CONTAINS[c] "tab" OR name CONTAINS[c] "tab")');
    for (const button of buttons) {
      await browser.execute("mobile: touchAndHold", { elementId: await button.elementId, duration: 1.5 });
      const item = await browser.$('-ios predicate string:label == "New Private Tab"');
      if (await item.isExisting()) {
        await item.click();
        out.opened = `via ${await button.getAttribute("name")}`;
        break;
      }
      await browser.execute("mobile: tap", { x: 5, y: 400 }).catch(() => {}); // dismiss any menu
    }
    if (!out.opened) throw new Error("no New Private Tab menu item found");
    await browser.pause(2000);
    // First private tab shows a "Locked Private Browsing" sheet over the page.
    const notNow = await browser.$$('-ios predicate string:label == "Not Now"');
    if (notNow.length > 0) await notNow[0].click();
    const webviews = (await browser.getContexts()).map(String).filter((c) => c.startsWith("WEBVIEW"));
    out.contexts = webviews;
    await browser.switchContext(webviews[webviews.length - 1]);
    await browser.url(`${base}?storagecheck`);
    out.rawProbe = await rawProbe();
    out.afterStart = await startGame("private");
    await browser.execute(() => window.__ibeetkidz_storagecheck__.edit());
    await browser.pause(3000);
    out.afterEdit = await browser.execute(READ_PAGE);
    await shot("private-3-after-edit");
  } catch (e) {
    out.error = String(e && e.message || e);
    await shot("private-error");
  }
  return out;
}

for (const base of targets) {
  const tag = base.includes("localhost") ? "branch" : "live";
  const entry = { target: base, steps: {} };
  results.push(entry);
  try {
    await browser.url(`${base}?storagecheck`);
    entry.steps.rawProbe = await rawProbe();
    entry.steps.afterStart = await startGame(tag);
    if (entry.steps.afterStart.hook) {
      await browser.execute(() => window.__ibeetkidz_storagecheck__.edit());
      await browser.pause(3000);
      entry.steps.afterEdit = await browser.execute(READ_PAGE);
      await shot(`${tag}-3-after-edit`);
      await browser.url(`${base}?storagecheck`);
      entry.steps.afterReload = await startGame(`${tag}-reload`);
      await browser.pause(15_000); // let a slow IndexedDB answer arrive
      await browser.execute(() => window.__ibeetkidz_storagecheck__.edit());
      await browser.pause(3000);
      entry.steps.afterReloadEdit = await browser.execute(READ_PAGE);
      await shot(`${tag}-reload-3-after-edit`);
    } else {
      entry.steps.afterEdit = "this build has no ?storagecheck edit hook; START path only";
    }
  } catch (e) {
    entry.error = String(e && e.stack || e);
    await shot(`${tag}-error`);
  }
  console.log(JSON.stringify(entry, null, 2));
}

// Last, so its tab cannot carry over into the normal-window checks above.
const branch = targets.find((t) => t.includes("localhost"));
if (branch) results.push({ target: `${branch} (Private Browsing)`, steps: await privatePass(branch) });

writeFileSync(`${outDir}/report.json`, JSON.stringify(results, null, 2));
await browser.deleteSession();
if (results.some((r) => r.error)) process.exit(1);
