import { expect, test, type Page } from "@playwright/test";

interface FocusStateSnapshot {
  active: boolean;
  grabbed: boolean;
  sceneKey: string | null;
  targetName: string | null;
  rect: { x: number; y: number; width: number; height: number } | null;
  candidateCount: number;
  trappedByBackdrop: boolean;
}

interface MockGamepadState {
  pressed: number[];
  axes: [number, number, number, number];
}

function getFocusState(page: Page): Promise<FocusStateSnapshot> {
  return page.evaluate(() => {
    const bridge = (window as unknown as {
      __ibeetkidz_test__?: { focusState: () => FocusStateSnapshot };
    }).__ibeetkidz_test__;
    if (!bridge) throw new Error("__ibeetkidz_test__ unavailable");
    return bridge.focusState();
  });
}

function getProject(page: Page): Promise<{
  tempoBpm: number;
  activePartId: string;
  parts: { id: string; layers: { id: string; kind: string; wobble?: number; cells?: boolean[] }[] }[];
  train: { instanceId: string; partId: string }[];
}> {
  return page.evaluate(() => {
    const bridge = (window as unknown as {
      __ibeetkidz_test__: {
        getProject: () => {
          tempoBpm: number;
          activePartId: string;
          parts: { id: string; layers: { id: string; kind: string; wobble?: number; cells?: boolean[] }[] }[];
          train: { instanceId: string; partId: string }[];
        };
      };
    }).__ibeetkidz_test__;
    return bridge.getProject();
  });
}

async function waitForScene(page: Page, key: string): Promise<void> {
  await page.waitForFunction((k) => {
    const s = (window as unknown as {
      __ibeetkidz_test__?: { getScene: () => { scene?: { key?: string } } | null };
    }).__ibeetkidz_test__?.getScene();
    return s?.scene?.key === k;
  }, key);
}

async function focusTarget(page: Page, pattern: string | RegExp): Promise<FocusStateSnapshot> {
  const maxSteps = 90;
  for (let i = 0; i < maxSteps; i += 1) {
    await page.keyboard.press("Tab");
    const state = await getFocusState(page);
    if (
      state.targetName &&
      (typeof pattern === "string" ? state.targetName === pattern : pattern.test(state.targetName))
    ) {
      return state;
    }
  }
  const last = await getFocusState(page);
  throw new Error(`Timed out cycling focus for ${String(pattern)} (last=${last.targetName}, count=${last.candidateCount})`);
}

async function setMockGamepad(page: Page, state: MockGamepadState | null): Promise<void> {
  await page.evaluate((next) => {
    const win = window as unknown as { __setMockGamepad?: (s: MockGamepadState | null) => void };
    win.__setMockGamepad?.(next);
  }, state);
}

test("keyboard boots cleanly, traps modals, grabs sliders, and hides on mouse input", async ({ page }) => {
  const crashes: string[] = [];
  page.on("pageerror", (e) => crashes.push(e.message));

  await page.goto("/");
  const start = page.getByRole("button", { name: /tap to start/i });
  await expect(start).toBeVisible();
  await expect(start).toBeFocused();

  await page.keyboard.press("Enter");
  await waitForScene(page, "MapScene");

  // Mouse/touch play never starts with a visible focus ring.
  expect((await getFocusState(page)).active).toBe(false);

  // Navigate MapScene -> WorkshopScene purely by keyboard.
  await focusTarget(page, /workshop/i);
  expect((await getFocusState(page)).active).toBe(true);
  await page.keyboard.press("Enter");
  await waitForScene(page, "WorkshopScene");

  // Real pointer move wakes mouse mode and hides focus ring immediately.
  await page.mouse.move(40, 40);
  await page.mouse.move(120, 120);
  await expect.poll(async () => (await getFocusState(page)).active).toBe(false);

  // Wake focus back up and open Paint Box via keyboard, testing strict modal trapping.
  await focusTarget(page, "workshop-control:paint-button");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await getFocusState(page)).trappedByBackdrop).toBe(true);

  const modalCount = (await getFocusState(page)).candidateCount;
  expect(modalCount).toBeGreaterThanOrEqual(8);
  expect(modalCount).toBeLessThan(16);
  const visitedNames = new Set<string>();
  for (let i = 0; i < modalCount + 2; i += 1) {
    await page.keyboard.press("Tab");
    const st = await getFocusState(page);
    expect(st.trappedByBackdrop).toBe(true);
    if (st.targetName) visitedNames.add(st.targetName);
  }
  expect(visitedNames.has("workshop-control:paint-button")).toBe(false);

  await page.keyboard.press("Escape");
  await expect.poll(async () => (await getFocusState(page)).trappedByBackdrop).toBe(false);

  // Open Melody editor purely by keyboard (inst-piano adds melody lane and opens editor).
  await focusTarget(page, "inst-piano");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await getFocusState(page)).trappedByBackdrop).toBe(true);

  await focusTarget(page, "melody:knob-wobble");
  await page.keyboard.press("Enter");
  expect((await getFocusState(page)).grabbed).toBe(true);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => {
    const p = await getProject(page);
    const active = p.parts.find((x) => x.id === p.activePartId);
    const m = active?.layers.find((l) => l.kind === "melody");
    return m?.wobble ?? 0;
  }).toBeGreaterThan(0.15);

  // Escape releases grab first without closing modal, second Escape closes modal.
  await page.keyboard.press("Escape");
  expect((await getFocusState(page)).grabbed).toBe(false);
  expect((await getFocusState(page)).trappedByBackdrop).toBe(true);
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await getFocusState(page)).trappedByBackdrop).toBe(false);

  // P toggles transport safely without errors.
  await page.keyboard.press("p");
  await page.waitForTimeout(80);
  await page.keyboard.press("p");

  // Navigate to Track and adjust speed slider via grab mode.
  await page.evaluate(() => {
    const b = (window as unknown as {
      __ibeetkidz_test__: { dispatch: (cmd: { type: string; view: string }) => void };
    }).__ibeetkidz_test__;
    b.dispatch({ type: "setActiveView", view: "track" });
  });
  await waitForScene(page, "TrackV3Scene");

  const startTempo = (await getProject(page)).tempoBpm;
  await focusTarget(page, "track-control:speed");
  await page.keyboard.press("Enter");
  expect((await getFocusState(page)).grabbed).toBe(true);
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await getProject(page)).tempoBpm).toBe(startTempo + 10);
  await page.keyboard.press("Escape");
  expect((await getFocusState(page)).grabbed).toBe(false);

  expect(crashes).toEqual([]);
});

test("gamepad boots BootGate, navigates with D-pad/A/B, triggers Undo/Redo, and plays Magic Pad", async ({ page }) => {
  const crashes: string[] = [];
  page.on("pageerror", (e) => crashes.push(e.message));

  await page.addInitScript(() => {
    let state: { pressed: number[]; axes: [number, number, number, number] } | null = null;
    (window as unknown as { __setMockGamepad?: (s: typeof state) => void }).__setMockGamepad = (s) => {
      state = s;
    };
    navigator.getGamepads = () => {
      if (!state) return [null];
      const buttons = Array.from({ length: 16 }, (_, idx) => ({
        pressed: state!.pressed.includes(idx),
        touched: state!.pressed.includes(idx),
        value: state!.pressed.includes(idx) ? 1 : 0,
      })) as unknown as readonly GamepadButton[];
      return [{
        id: "Mock Pad",
        index: 0,
        connected: true,
        mapping: "standard",
        axes: state.axes,
        buttons,
        timestamp: performance.now(),
        hapticActuators: [],
        vibrationActuator: null,
      } as unknown as Gamepad];
    };
  });

  await page.goto("/");
  await expect(page.getByRole("button", { name: /tap to start/i })).toBeVisible();

  // Press Gamepad A (button 0) with zero clicks or key events to clear BootGate.
  await setMockGamepad(page, { pressed: [0], axes: [0, 0, 0, 0] });
  await waitForScene(page, "MapScene");
  await setMockGamepad(page, { pressed: [], axes: [0, 0, 0, 0] });
  await page.waitForTimeout(40);

  // Move to Workshop via bridge and test D-pad navigation + X undo / Y redo.
  await page.evaluate(() => {
    const b = (window as unknown as {
      __ibeetkidz_test__: { emit: (e: string, ...a: unknown[]) => void };
    }).__ibeetkidz_test__;
    b.emit("map-nav", "workshop");
  });
  await waitForScene(page, "WorkshopScene");

  await setMockGamepad(page, { pressed: [15], axes: [0, 0, 0, 0] }); // D-pad Right
  await expect.poll(async () => (await getFocusState(page)).active).toBe(true);
  await setMockGamepad(page, { pressed: [], axes: [0, 0, 0, 0] });

  // Clear starter beat, then press X (undo) and Y (redo) on the controller.
  await page.evaluate(() => {
    const b = (window as unknown as { __ibeetkidz_test__: { emit: (e: string, ...a: unknown[]) => void } }).__ibeetkidz_test__;
    b.emit("starter-clear");
  });
  await expect.poll(async () => {
    const p = await getProject(page);
    return p.parts.find((x) => x.id === p.activePartId)?.layers.length ?? -1;
  }).toBe(0);

  await setMockGamepad(page, { pressed: [2], axes: [0, 0, 0, 0] }); // X -> Undo
  await expect.poll(async () => {
    const p = await getProject(page);
    return p.parts.find((x) => x.id === p.activePartId)?.layers.length ?? 0;
  }).toBeGreaterThan(0);
  await setMockGamepad(page, { pressed: [], axes: [0, 0, 0, 0] });
  await page.waitForTimeout(40);

  await setMockGamepad(page, { pressed: [3], axes: [0, 0, 0, 0] }); // Y -> Redo
  await expect.poll(async () => {
    const p = await getProject(page);
    return p.parts.find((x) => x.id === p.activePartId)?.layers.length ?? -1;
  }).toBe(0);
  await setMockGamepad(page, { pressed: [], axes: [0, 0, 0, 0] });
  await page.waitForTimeout(40);

  // Open Magic Pad, drive Right Stick continuously, cycle wave with R1, and close with B.
  await page.evaluate(() => {
    const b = (window as unknown as { __ibeetkidz_test__: { emit: (e: string, ...a: unknown[]) => void } }).__ibeetkidz_test__;
    b.emit("workshop-open-tool", "theremin-xy");
  });
  await expect.poll(async () => (await getFocusState(page)).trappedByBackdrop).toBe(true);

  await setMockGamepad(page, { pressed: [5], axes: [0, 0, 0.65, -0.5] }); // R1 + Right Stick
  await page.waitForTimeout(80);
  await setMockGamepad(page, { pressed: [], axes: [0, 0, 0, 0] });
  await page.waitForTimeout(40);

  await setMockGamepad(page, { pressed: [1], axes: [0, 0, 0, 0] }); // B -> Close
  await expect.poll(async () => (await getFocusState(page)).trappedByBackdrop).toBe(false);
  await setMockGamepad(page, { pressed: [], axes: [0, 0, 0, 0] });

  expect(crashes).toEqual([]);
});
