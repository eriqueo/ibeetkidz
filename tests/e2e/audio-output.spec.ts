import { expect, test, type Page } from "@playwright/test";

// Audio must actually REACH the master output — not just "the transport clock
// ran". The train animating while the app is silent is exactly the failure
// mode that motivated this: the transport drives the visuals even when no
// samples flow. `audioDiag().masterPeak` reads the destination-tapped diagnostic
// analyser, so a peak > 0 is real signal.

async function boot(page: Page): Promise<void> {
  await page.goto("/");
  const start = page.getByRole("button", { name: /tap to start/i });
  await expect(start).toBeVisible();
  await start.click({ force: true });
  await page.waitForFunction(() => !!(window as any).__ibeetkidz_test__);
}

function emit(page: Page, event: string, ...args: unknown[]): Promise<void> {
  return page.evaluate(
    ([ev, a]) => void (window as any).__ibeetkidz_test__.emit(ev, ...(a as unknown[])),
    [event, args] as const,
  );
}

const diag = (page: Page) =>
  page.evaluate(() => (window as any).__ibeetkidz_test__.audioDiag());

test("the first Guitar note previews and plays through the master output", async ({ page }) => {
  // Real-audio fidelity proof: asserts actual samples reach the destination.
  // GitHub runners' audio stacks are unreliable run-to-run (this spec passed
  // on two consecutive main pushes, then read permanent silence on the third,
  // with no code change in its path) — so it gates LOCAL runs, where a real
  // audio device exists, and is skipped on shared CI runners.
  test.skip(!!(globalThis as any).process?.env?.CI, "hardware-audio proof — run locally, CI runner audio is unreliable");
  await boot(page);
  await page.evaluate(() =>
    (window as any).__ibeetkidz_test__.dispatch({ type: "setActiveView", view: "workshop" }),
  );
  await page.waitForFunction(() => {
    const s = (window as any).__ibeetkidz_test__?.getScene();
    return !!s && s.scene?.key === "WorkshopScene";
  });

  // Remove starter drums so their output cannot pass a melody assertion.
  await emit(page, "starter-clear");
  await emit(page, "workshop-add-melody", "guitar");
  await page.waitForFunction(() => {
    const scene = window.__ibeetkidz_test__?.getScene() as { activeToolId?: string } | null;
    return scene?.activeToolId === "melody-editor";
  });
  const previewPeak = await page.evaluate(async () => {
    const bridge = window.__ibeetkidz_test__!;
    bridge.emit("tool-melody-toggle", 2, 5);
    let peak = 0;
    for (let sample = 0; sample < 48; sample++) {
      peak = Math.max(peak, bridge.audioDiag().masterPeak);
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    return peak;
  });
  expect(previewPeak, "the first Guitar preview must make a sound").toBeGreaterThan(0.02);
  await expect.poll(async () => (await diag(page)).masterPeak).toBe(0);
  await emit(page, "transport-play", "loop");

  // The context must be running and the transport started…
  await expect.poll(async () => (await diag(page)).contextState).toBe("running");
  await expect.poll(async () => (await diag(page)).transportState).toBe("started");

  // …and within a couple of bars, signal must show up at the destination.
  await expect
    .poll(
      async () => (await diag(page)).masterPeak,
      { timeout: 8000, message: "no samples reached the master output" },
    )
    .toBeGreaterThan(0.02);

  await emit(page, "transport-stop");
});

test("deleting two Workshop rows leaves the other lanes playing on the same beat", async ({ page }) => {
  test.skip(!!(globalThis as any).process?.env?.CI, "hardware-audio proof — run locally, CI runner audio is unreliable");
  await boot(page);
  await page.waitForFunction(() => window.__ibeetkidz_test__?.engineStarted());
  await page.evaluate(() => {
    const { dispatch, emit } = window.__ibeetkidz_test__!;
    emit("starter-clear");
    dispatch({ type: "setActiveView", view: "workshop" });
    dispatch({ type: "setTempo", bpm: 120 });
    const sounds = ["kick", "snare", "hihat", "tom", "cowbell", "clap"];
    sounds.forEach((assetId, index) => {
      const id = `lane-${assetId}`;
      dispatch({ type: "addClip", clip: {
        id, source: { kind: "builtin", assetId }, effects: [], color: "#fff", label: assetId,
      } });
      dispatch({ type: "addLayer", layer: {
        id, clipId: id, kind: index === 0 ? "melody" : "drum",
        instrument: "organ", volume: 0.55, muted: false, echo: 0, tone: 1, wave: "triangle",
        notes: Array.from({ length: 16 }, (_, step) => step === 0 ? [{ row: 0, length: 16 }] : []),
        steps: Array.from({ length: 16 }, (_, step) => step === 0 ? { row: 0, length: 1 } : null),
      } });
    });
  });
  await page.waitForFunction(() => window.__ibeetkidz_test__?.getScene()?.scene.key === "WorkshopScene");
  await emit(page, "workshop-open-board");
  await emit(page, "transport-play", "loop");
  await page.waitForFunction(() => window.__ibeetkidz_test__?.audioDiag().transportState === "started");

  const result = await page.evaluate(async () => {
    const { audioDiag, emit, getProject } = window.__ibeetkidz_test__!;
    const until = async (time: number): Promise<void> => {
      while (audioDiag().currentTime < time) await new Promise((resolve) => setTimeout(resolve, 10));
    };
    const start = audioDiag().currentTime;
    await until(start + 0.7); // The downbeat drums have ended; the organ is still holding.
    const before = audioDiag();
    emit("workshop-layer-delete", "lane-clap");
    await until(start + 0.82);
    emit("workshop-layer-delete", "lane-cowbell");
    const samples = [];
    for (let time = start + 0.95; time < start + 1.5; time += 0.05) {
      await until(time);
      const { transportBpm, masterPeak, transportState } = audioDiag();
      samples.push({ transportBpm, masterPeak, transportState });
    }
    emit("transport-stop");
    const project = getProject();
    const layers = project.parts.find((part) => part.id === project.activePartId)!.layers.length;
    return { before, samples, layers };
  });

  expect(result.layers).toBe(4);
  expect(result.before.masterPeak).toBeGreaterThan(0.02);
  for (const sample of result.samples) {
    expect(sample.transportBpm).toBeCloseTo(120);
    expect(sample.transportState).toBe("started");
    expect(sample.masterPeak, "the untouched organ was cut off in the middle of its note").toBeGreaterThan(0.02);
  }
});
