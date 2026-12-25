import { expect, test, type Page } from "@playwright/test";

declare global {
  interface Window {
    __ibkMicAudit?: {
      delayMs: number;
      streams: MediaStream[];
    };
  }
}

async function instrumentMic(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const audit = { delayMs: 0, streams: [] as MediaStream[] };
    window.__ibkMicAudit = audit;
    navigator.mediaDevices.getUserMedia = async (...args) => {
      const delayMs = audit.delayMs;
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const stream = await original(...args);
      audit.streams.push(stream);
      return stream;
    };
  });
}

async function boot(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: /tap to start/i }).click({ force: true });
  await page.waitForFunction(() => !!(window as any).__ibeetkidz_test__);
}

async function go(page: Page, view: string, scene: string): Promise<void> {
  await page.evaluate(
    (nextView) => void (window as any).__ibeetkidz_test__.dispatch({
      type: "setActiveView",
      view: nextView,
    }),
    view,
  );
  await page.waitForFunction(
    (sceneKey) => (window as any).__ibeetkidz_test__?.getScene()?.scene?.key === sceneKey,
    scene,
  );
}

const recordingClipCount = (page: Page): Promise<number> =>
  page.evaluate(() => Object.values((window as any).__ibeetkidz_test__.getProject().clips)
    .filter((clip: any) => clip.source?.kind === "recording").length);

const trackState = (page: Page, index: number): Promise<MediaStreamTrackState | null> =>
  page.evaluate(
    (streamIndex) => window.__ibkMicAudit?.streams[streamIndex]?.getAudioTracks()[0]?.readyState ?? null,
    index,
  );

test("leaving Workshop cancels opening and live microphone takes", async ({ page }) => {
  await instrumentMic(page);
  await boot(page);
  await go(page, "workshop", "WorkshopScene");

  // Navigate while permission/hardware startup is still pending. A stream that
  // resolves after Workshop has unmounted belongs to the abandoned take and
  // must be stopped before any recorder is allowed to survive.
  await page.evaluate(() => {
    window.__ibkMicAudit!.delayMs = 500;
    (window as any).__ibeetkidz_test__.emit("tool-voice-record", true);
    (window as any).__ibeetkidz_test__.dispatch({ type: "setActiveView", view: "map" });
  });
  await page.waitForFunction(() => window.__ibkMicAudit?.streams.length === 1);
  await expect.poll(() => trackState(page, 0)).toBe("ended");
  expect(await recordingClipCount(page)).toBe(0);

  // Cancellation is not a poisoned recorder state: a later take can open, and
  // navigating away from that live take releases the browser's physical track.
  await go(page, "workshop", "WorkshopScene");
  await page.evaluate(() => {
    window.__ibkMicAudit!.delayMs = 0;
    (window as any).__ibeetkidz_test__.emit("tool-voice-record", true);
  });
  await page.waitForFunction(() => window.__ibkMicAudit?.streams.length === 2);
  await expect.poll(() => trackState(page, 1)).toBe("live");
  await go(page, "map", "MapScene");
  await expect.poll(() => trackState(page, 1)).toBe("ended");
  expect(await recordingClipCount(page)).toBe(0);
});

const voicePanel = (page: Page) =>
  page.evaluate(() => {
    const panel = (window as any).__ibeetkidz_test__.getScene().toolPanels["record-voicefx"];
    return { button: panel.recordBtn.label.text as string, status: panel.status.text as string };
  });

/** The record button's middle, in page pixels. */
const recordButtonAt = (page: Page) =>
  page.evaluate(() => {
    const scene = (window as any).__ibeetkidz_test__.getScene();
    const { centerX, centerY } = scene.toolPanels["record-voicefx"].recordBtn.container.getBounds();
    const canvas = scene.game.canvas.getBoundingClientRect();
    return {
      x: canvas.left + (centerX * canvas.width) / scene.scale.width,
      y: canvas.top + (centerY * canvas.height) / scene.scale.height,
    };
  });

test("tapping the record button records until the next tap", async ({ page }) => {
  await instrumentMic(page);
  await boot(page);
  await go(page, "workshop", "WorkshopScene");
  await page.evaluate(() => (window as any).__ibeetkidz_test__.emit("workshop-open-tool", "record-voicefx"));
  await expect.poll(async () => (await voicePanel(page)).button).toBe("RECORD");
  const at = await recordButtonAt(page);

  // Even when the finger is gone before the mic opens, as it is the first time,
  // while the browser asks for permission.
  await page.evaluate(() => { window.__ibkMicAudit!.delayMs = 300; });
  await page.mouse.click(at.x, at.y);
  await expect.poll(() => trackState(page, 0)).toBe("live");
  await page.waitForTimeout(1200);
  expect(await trackState(page, 0)).toBe("live");
  expect(await voicePanel(page)).toEqual({ button: "STOP", status: "Recording… tap again to stop!" });

  await page.mouse.click(at.x, at.y);
  await expect.poll(() => trackState(page, 0)).toBe("ended");
  await expect.poll(async () => (await voicePanel(page)).button).toBe("RECORD AGAIN");

  // DONE works while a tapped recording is running, and lets go of the mic.
  await page.mouse.click(at.x, at.y);
  await expect.poll(() => trackState(page, 1)).toBe("live");
  await expect.poll(async () => (await voicePanel(page)).status).toBe("Recording… tap again to stop!");
  await page.keyboard.press("Escape");
  await expect.poll(() => trackState(page, 1)).toBe("ended");
});

test("a recording left by closing the panel cannot cut the next one short", async ({ page }) => {
  const openPanel = () =>
    page.evaluate(() => (window as any).__ibeetkidz_test__.emit("workshop-open-tool", "record-voicefx"));
  const recording = () =>
    expect.poll(async () => (await voicePanel(page)).status).toBe("Recording… tap again to stop!");
  await instrumentMic(page);
  await boot(page);
  await go(page, "workshop", "WorkshopScene");
  await openPanel();
  await expect.poll(async () => (await voicePanel(page)).button).toBe("RECORD");
  const at = await recordButtonAt(page);

  await page.mouse.click(at.x, at.y);
  await recording();
  const tapped = Date.now(); // this take would have ended by itself after ten seconds
  await page.keyboard.press("Escape");
  await expect.poll(() => trackState(page, 0)).toBe("ended");

  await page.waitForTimeout(6000);
  await openPanel();
  await expect.poll(async () => (await voicePanel(page)).button).toBe("RECORD");
  await page.mouse.click(at.x, at.y);
  await recording();
  await page.waitForTimeout(Math.max(0, tapped + 11_000 - Date.now()));
  expect(await trackState(page, 1)).toBe("live");
});

const send = (page: Page, event: string, ...args: unknown[]) =>
  page.evaluate(
    ([name, rest]) => (window as any).__ibeetkidz_test__.emit(name, ...(rest as unknown[])),
    [event, args] as const,
  );
/** Open My Voice and wait for it, as a child would before reaching for the button. */
const openVoice = async (page: Page) => {
  await send(page, "workshop-open-tool", "record-voicefx");
  await page.waitForFunction(
    () => (window as any).__ibeetkidz_test__.getScene().activeToolId === "record-voicefx",
  );
};
const tapRecord = async (page: Page) => {
  await send(page, "tool-voice-record", true);
  await send(page, "tool-voice-record", false);
};
const liveMics = (page: Page) =>
  page.evaluate(
    () => window.__ibkMicAudit!.streams.filter((s) => s.getAudioTracks()[0]!.readyState === "live").length,
  );

test("putting a voice in the car turns the mic off", async ({ page }) => {
  await instrumentMic(page);
  await boot(page);
  await go(page, "workshop", "WorkshopScene");
  await openVoice(page);
  await tapRecord(page);
  await expect.poll(() => liveMics(page)).toBe(1);
  await page.waitForTimeout(700);
  await tapRecord(page);
  await expect.poll(() => recordingClipCount(page)).toBe(1);

  await tapRecord(page);
  await expect.poll(() => liveMics(page)).toBe(1);
  await send(page, "tool-voice-send");
  await expect.poll(() => liveMics(page)).toBe(0);
  // And the panel does not claim to be recording when it is opened again.
  await openVoice(page);
  await expect.poll(async () => (await voicePanel(page)).status).not.toContain("Recording");
});

test("tapping stop and record in a flurry keeps every take and leaves no mic on", async ({ page }) => {
  await instrumentMic(page);
  await boot(page);
  await go(page, "workshop", "WorkshopScene");
  await openVoice(page);
  for (let take = 1; take <= 3; take++) {
    await expect.poll(async () => {
      await page.waitForTimeout(100);
      if ((await liveMics(page)) === 0) await tapRecord(page);
      return liveMics(page);
    }).toBe(1);
    await page.waitForTimeout(700);
    // Stop, and at once tap again: the take being saved must not be disturbed.
    await page.evaluate(() => {
      const emit = (window as any).__ibeetkidz_test__.emit;
      for (let i = 0; i < 3; i++) {
        emit("tool-voice-record", true);
        emit("tool-voice-record", false);
      }
    });
    await expect.poll(() => recordingClipCount(page)).toBe(take);
  }
  await go(page, "map", "MapScene");
  await expect.poll(() => liveMics(page)).toBe(0);
});

test("a slow mic from a closed panel does not disturb the next recording", async ({ page }) => {
  await instrumentMic(page);
  await boot(page);
  await go(page, "workshop", "WorkshopScene");
  await openVoice(page);
  await page.evaluate(() => { window.__ibkMicAudit!.delayMs = 600; });
  await tapRecord(page);
  await page.waitForTimeout(100);
  await page.keyboard.press("Escape");
  await expect.poll(() => page.evaluate(() =>
    (window as any).__ibeetkidz_test__.getScene().activeToolId,
  )).toBeNull();
  await page.evaluate(() => { window.__ibkMicAudit!.delayMs = 1200; });
  await openVoice(page);
  await send(page, "tool-voice-record", true);
  // The first mic opens now, the second only later.
  await page.waitForFunction(() => window.__ibkMicAudit!.streams.length === 1);
  await page.waitForTimeout(100);
  await send(page, "tool-voice-record", false);
  await expect.poll(async () => (await voicePanel(page)).status).toBe("Recording… tap again to stop!");
  expect(await liveMics(page)).toBe(1);
  await go(page, "map", "MapScene");
  await expect.poll(() => liveMics(page)).toBe(0);
});
