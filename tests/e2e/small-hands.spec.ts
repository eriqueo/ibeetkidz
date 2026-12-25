import { expect, test, type CDPSession, type Page } from "@playwright/test";
import { gameHasDrawn, namedPhaserPoint } from "./phaser-pixels.ts";

// A three-year-old's hands: a palm on the glass, two taps where one was meant, a tablet
// closed the moment the song is right. Every press is a real touch at a child's timing.

test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true });

interface Finger { readonly x: number; readonly y: number; readonly id: number }

let hand: CDPSession;
const touch = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: Finger[]) =>
  hand.send("Input.dispatchTouchEvent", { type, touchPoints });

async function boot(page: Page): Promise<void> {
  hand = await page.context().newCDPSession(page);
  await page.goto("/");
  await start(page);
}

async function start(page: Page): Promise<void> {
  await page.getByRole("button", { name: /tap to start/i }).click({ force: true });
  await page.waitForFunction(() => !!window.__ibeetkidz_test__?.engineStarted());
}

async function go(page: Page, view: string, key: string): Promise<void> {
  await page.evaluate((v) => (window as any).__ibeetkidz_test__.dispatch({ type: "setActiveView", view: v }), view);
  await onScreen(page, key);
}

const onScreen = (page: Page, key: string) =>
  page.waitForFunction((k) => (window as any).__ibeetkidz_test__?.getScene()?.scene?.key === k, key);

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Taps by the clock, as a finger does. Waiting for the page to answer each touch would
 *  stretch a double tap past the app's limit whenever the test machine is slow. */
async function tapAt(at: Finger, times = 1, gapMs = 120): Promise<void> {
  const sent: Promise<unknown>[] = [];
  for (let i = 0; i < times; i++) {
    if (i > 0) await sleep(gapMs);
    sent.push(touch("touchStart", [at]));
    await sleep(60);
    sent.push(touch("touchEnd", []));
  }
  await Promise.all(sent);
}

const tap = async (page: Page, name: string, times = 1): Promise<void> =>
  tapAt({ ...await namedPhaserPoint(page, name), id: 1 }, times);

const emit = (page: Page, ...args: unknown[]) =>
  page.evaluate((a) => (window as any).__ibeetkidz_test__.emit(...a), args);
const project = (page: Page): Promise<any> =>
  page.evaluate(() => (window as any).__ibeetkidz_test__.getProject());
const laneIds = async (page: Page): Promise<string[]> => {
  const p = await project(page);
  return p.parts.find((x: any) => x.id === p.activePartId).layers.map((l: any) => l.id);
};
const transport = (page: Page) =>
  page.evaluate(() => (window as any).__ibeetkidz_test__.audioDiag().transportState);
const arrowShown = (page: Page) =>
  page.evaluate(() => !!(window as any).__ibeetkidz_test__.getScene().children.getByName("pointing-arrow"));
const openTool = (page: Page) =>
  page.evaluate(() => (window as any).__ibeetkidz_test__.getScene().activeToolId);
async function recordButton(page: Page, tool: string): Promise<Finger> {
  await gameHasDrawn(page);
  return page.evaluate((t) => {
    const scene = (window as any).__ibeetkidz_test__.getScene();
    const at = scene.toolPanels[t].recordBtn.container.getWorldTransformMatrix();
    const canvas = document.querySelector("canvas")!.getBoundingClientRect();
    const k = canvas.width / scene.scale.gameSize.width;
    return { x: canvas.left + at.tx * k, y: canvas.top + at.ty * k, id: 1 };
  }, tool);
}
const emptyTheTrain = (page: Page) => page.evaluate(() => {
  const t = (window as any).__ibeetkidz_test__;
  for (const car of t.getProject().train) t.dispatch({ type: "removeFromTrain", instanceId: car.instanceId });
});
const fillTheCar = async (page: Page) => {
  for (const drum of ["cowbell", "clap", "tom"]) await emit(page, "workshop-instrument-added", "drum", drum);
  await expect.poll(async () => (await laneIds(page)).length).toBe(6);
};

test("buttons answer while another finger rests on the screen", async ({ page }) => {
  await boot(page);
  await go(page, "workshop", "WorkshopScene");
  const palm = { x: 590, y: 90, id: 1 };
  const finger = { ...await namedPhaserPoint(page, "workshop-control:btn-tempo-up"), id: 2 };
  const before = (await project(page)).tempoBpm;
  await touch("touchStart", [palm]);
  await touch("touchStart", [palm, finger]);
  await page.waitForTimeout(60);
  await touch("touchEnd", [finger]);
  await expect.poll(async () => (await project(page)).tempoBpm).toBeGreaterThan(before);
  await touch("touchEnd", []);
});

test("a second finger does not take over the speed slider", async ({ page }) => {
  await boot(page);
  await go(page, "track", "TrackV3Scene");
  const text = () => page.evaluate(() => (window as any).__ibeetkidz_test__.getScene().tempoText.text);
  const slider = { ...await namedPhaserPoint(page, "track-control:speed"), id: 1 };
  const other = { x: 900, y: 420, id: 2 };
  await touch("touchStart", [slider]);
  const held = await text();
  await touch("touchStart", [slider, other]);
  await touch("touchMove", [slider, { ...other, x: 960 }]);
  await page.waitForTimeout(100);
  expect(await text()).toBe(held);
  await touch("touchEnd", [other]);
  await touch("touchMove", [{ ...slider, x: slider.x + 30 }]);
  await expect.poll(text).not.toBe(held);
  await touch("touchEnd", []);
});

test("a double tap does one thing, not the next thing too", async ({ page }) => {
  await boot(page);
  await go(page, "yard", "YardScene");
  await tap(page, "btn-yard-workshop", 2);
  await onScreen(page, "WorkshopScene");
  await page.waitForTimeout(800); // MAP sits where the Yard's WORKSHOP was
  expect((await project(page)).activeView).toBe("workshop");

  await emit(page, "workshop-open-tool", "beat-grid");
  await tap(page, "workshop-tool:beat-grid:delete:beat-kick", 2);
  await expect.poll(() => laneIds(page)).toEqual(["beat-snare", "beat-hihat"]);
  await page.waitForTimeout(400);
  expect(await laneIds(page)).toEqual(["beat-snare", "beat-hihat"]);

  await go(page, "track", "TrackV3Scene");
  await tap(page, "track-control:btn-track-ride", 2);
  await expect.poll(() => transport(page)).toBe("started");
  await page.waitForTimeout(500);
  expect(await transport(page)).toBe("started");
});

test("a song survives closing the page straight after a change", async ({ page }) => {
  await boot(page);
  await go(page, "workshop", "WorkshopScene");
  await page.waitForTimeout(1200);
  await emit(page, "workshop-instrument-added", "drum", "clap");
  await expect.poll(async () => (await laneIds(page)).length).toBe(4);
  await page.reload();
  await start(page);
  await expect.poll(async () => (await laneIds(page)).length).toBe(4);
});

test("a song is saved while the child keeps tapping", async ({ page }) => {
  await boot(page);
  await go(page, "workshop", "WorkshopScene");
  await page.waitForTimeout(1200);
  const saved = () => page.evaluate(() => localStorage.getItem("ibeetkidz:projects"));
  const before = await saved();
  const until = Date.now() + 4500;
  while (Date.now() < until) {
    await emit(page, "tempo-changed", Date.now() % 2 ? 5 : -5);
    await page.waitForTimeout(250);
  }
  expect(await saved()).not.toBe(before);
});

test("clearing the train as it leaves does not strand the child on an empty Track", async ({ page }) => {
  await boot(page);
  await go(page, "yard", "YardScene");
  await tap(page, "btn-yard-track");
  await emit(page, "yard-clear-train");
  await page.waitForTimeout(1800);
  expect((await project(page)).activeView).toBe("yard");
  // The Yard still works: HITCH a car and go.
  await tap(page, "btn-add-to-train");
  await expect.poll(async () => (await project(page)).train.length).toBe(1);
});

test("an arrow shows what comes first when a tap cannot work yet", async ({ page }) => {
  await boot(page);
  await go(page, "track", "TrackV3Scene");
  await emptyTheTrain(page);
  await tap(page, "track-control:btn-track-ride");
  await expect.poll(() => arrowShown(page)).toBe(true);
  await tap(page, "track-control:btn-nav-map");
  await onScreen(page, "MapScene");
  await page.waitForTimeout(600);
  await tap(page, "hit-track");
  await expect.poll(() => arrowShown(page)).toBe(true);
  await tap(page, "hit-yard");
  await onScreen(page, "YardScene");
  await page.waitForTimeout(600);
  await tap(page, "btn-yard-track");
  await expect.poll(() => arrowShown(page)).toBe(true);
  // It gets out of the way as soon as the child acts.
  await tap(page, "btn-add-to-train");
  await expect.poll(() => arrowShown(page)).toBe(false);
});

test("a double tap on the Magic Pad's RECORD keeps recording", async ({ page }) => {
  await boot(page);
  await go(page, "workshop", "WorkshopScene");
  await emit(page, "workshop-open-tool", "theremin-xy");
  await expect.poll(() => openTool(page)).toBe("theremin-xy");
  const button = await recordButton(page, "theremin-xy");
  await tapAt(button, 2, 150);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() =>
    !!(window as any).__ibeetkidz_test__.getScene().toolPanels["theremin-xy"].lamp.blink)).toBe(true);
});

for (const tool of ["record-voicefx", "theremin-xy"]) {
  test(`DONE puts a ${tool} recording in the car, or shows that the car is full`, async ({ page }) => {
    await boot(page);
    await go(page, "workshop", "WorkshopScene");
    const take = async (): Promise<string> => {
      const clips = Object.keys((await project(page)).clips);
      await emit(page, "workshop-open-tool", tool);
      await expect.poll(() => openTool(page)).toBe(tool);
      const button = await recordButton(page, tool);
      const lamp = () => page.evaluate((t) =>
        !!(window as any).__ibeetkidz_test__.getScene().toolPanels[t].lamp.blink, tool);
      await touch("touchStart", [button]);
      await page.waitForTimeout(100);
      await touch("touchEnd", []);
      await expect.poll(lamp).toBe(true);
      await page.waitForTimeout(900);
      await touch("touchStart", [button]);
      await page.waitForTimeout(60);
      await touch("touchEnd", []);
      await expect.poll(lamp).toBe(false);
      await expect.poll(async () => Object.keys((await project(page)).clips).length).toBe(clips.length + 1);
      return Object.keys((await project(page)).clips).find((id) => !clips.includes(id))!;
    };

    const kept = await take();
    await tap(page, `workshop-tool:${tool}:done`);
    await expect.poll(() => openTool(page)).toBeNull();
    expect(await laneIds(page)).toContain(kept);

    await emit(page, "workshop-layer-delete", kept);
    await fillTheCar(page);
    const refused = await take();
    await tap(page, `workshop-tool:${tool}:done`);
    await expect(page.getByRole("status").filter({ hasText: "This car is full" })).toBeVisible();
    await expect.poll(() => arrowShown(page)).toBe(true);
    expect(await laneIds(page)).not.toContain(refused);
  });
}

for (const tool of ["record-voicefx", "voice-keys", "theremin-xy"]) {
  test(`DONE during a ${tool} recording keeps it: the first stops it, the next puts it in the car`, async ({ page }) => {
    await boot(page);
    await go(page, "workshop", "WorkshopScene");
    await emit(page, "workshop-open-tool", tool);
    await expect.poll(() => openTool(page)).toBe(tool);
    const button = await recordButton(page, tool);
    const lamp = () => page.evaluate((t) =>
      !!(window as any).__ibeetkidz_test__.getScene().toolPanels[t].lamp.blink, tool);
    const clips = async () => Object.keys((await project(page)).clips);
    const before = await clips();
    await touch("touchStart", [button]);
    await page.waitForTimeout(100);
    await touch("touchEnd", []);
    await expect.poll(lamp).toBe(true);
    await page.waitForTimeout(900);

    const done = `workshop-tool:${tool}:done`;
    await tap(page, done);
    await expect.poll(async () => (await clips()).length).toBe(before.length + 1);
    expect(await openTool(page)).toBe(tool);
    const kept = (await clips()).find((id) => !before.includes(id))!;
    await expect.poll(async () => {
      await tap(page, done);
      return openTool(page);
    }).toBeNull();
    expect(await laneIds(page)).toContain(kept);
  });
}

test("a double tap on DONE during a recording still keeps it", async ({ page }) => {
  await boot(page);
  await go(page, "workshop", "WorkshopScene");
  await emit(page, "workshop-open-tool", "record-voicefx");
  await expect.poll(() => openTool(page)).toBe("record-voicefx");
  const before = Object.keys((await project(page)).clips).length;
  const button = await recordButton(page, "record-voicefx");
  await touch("touchStart", [button]);
  await page.waitForTimeout(1000); // held, not tapped
  const done = { ...await namedPhaserPoint(page, "workshop-tool:record-voicefx:done"), id: 2 };
  for (let i = 0; i < 2; i++) {
    await touch("touchStart", [button, done]);
    await page.waitForTimeout(60);
    await touch("touchEnd", [done]);
    await page.waitForTimeout(100);
  }
  await touch("touchEnd", []);
  await expect.poll(async () => Object.keys((await project(page)).clips).length).toBe(before + 1);
});
