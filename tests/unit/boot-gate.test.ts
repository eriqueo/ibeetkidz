// Boot honesty (S4). Three failure paths the app used to swallow:
//   1. `engine.start()` rejects  -> the gate froze on a disabled "TAP TO START".
//   2. no AudioContext / unreachable storage (Safari private mode throws on
//      `localStorage.setItem`) -> never checked at all.
//   3. `QuotaExceededError` -> thrown by the storage adapter, caught nowhere,
//      discarded by `void persist()`; the kid's work stopped saving in silence.
//
// jsdom, no JSX (vitest only collects `tests/unit/**/*.ts`), so components are
// mounted through `createElement` + `react-dom/client`.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type FC } from "react";
import { createRoot, type Root } from "react-dom/client";

// `src/game/EventBus.ts` imports Phaser as a value, and Phaser's module-init
// probes a real 2D canvas — which jsdom doesn't have. The bus only needs an
// event emitter here; nothing in this spec touches Phaser.
vi.mock("phaser", () => {
  class FakeEmitter {
    on(): this {
      return this;
    }
    off(): this {
      return this;
    }
    emit(): boolean {
      return true;
    }
    removeAllListeners(): this {
      return this;
    }
  }
  return {
    default: { Events: { EventEmitter: FakeEmitter } },
    Events: { EventEmitter: FakeEmitter },
  };
});

import { BootGate } from "../../src/components/BootGate.tsx";
import {
  AppProvider,
  clearStorageTrouble,
  useApp,
  type AppApi,
} from "../../src/app/context.tsx";
import { AudioEngine } from "../../src/core/audio-engine.ts";
import { LocalStoragePort } from "../../src/adapters/local-storage-port.ts";
import { ToneSoundPort } from "../../src/adapters/tone-sound-port.ts";
import { StorageError } from "../../src/ports/storage-port.ts";
import { QuotaExceededError } from "../../src/ports/storage-port.ts";
import { EventBus } from "../../src/game/EventBus.ts";
import { emptyProject, reduce } from "../../src/core/project-state.ts";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
let root: Root;

/** Grabs the live api out of the provider so a test can call `save()`. */
let api: AppApi | null = null;
const ApiProbe: FC = () => {
  api = useApp();
  return null;
};

async function mount(children: ReturnType<typeof createElement>): Promise<void> {
  await act(async () => {
    root.render(createElement(AppProvider, null, children, createElement(ApiProbe)));
  });
}

const bootButton = (): HTMLButtonElement => {
  const el = container.querySelector<HTMLButtonElement>("#boot-button");
  if (!el) throw new Error("no #boot-button");
  return el;
};

async function tapBoot(): Promise<void> {
  await act(async () => {
    bootButton().click();
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  // jsdom ships neither an AudioContext nor an IndexedDB; a healthy browser has
  // both, so the happy baseline is stubbed in and each test breaks one thing.
  vi.stubGlobal("AudioContext", class {});
  vi.stubGlobal("indexedDB", {} as IDBFactory);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  api = null;
  clearStorageTrouble();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("BootGate failure paths", () => {
  it("the composition root expires undo offers once, independent of scenes", async () => {
    vi.useFakeTimers();
    await mount(createElement("span", null));
    api?.dispatch({
      type: "addClip",
      clip: {
        id: "clip-undo-expiry",
        source: { kind: "builtin", assetId: "kick" },
        effects: [],
        color: "#ffffff",
        label: "Undo expiry test",
      },
    });
    const emit = vi.spyOn(EventBus, "emit");

    api?.dispatch({ type: "removeClip", clipId: "clip-undo-expiry" });
    expect(emit).toHaveBeenCalledWith("undo-offered", "Sound gone");
    emit.mockClear();

    await vi.advanceTimersByTimeAsync(6999);
    expect(emit).not.toHaveBeenCalledWith("undo-withdrawn");
    await vi.advanceTimersByTimeAsync(1);
    expect(emit).toHaveBeenCalledWith("undo-withdrawn");
  });

  it("persists recording blobs before publishing their project index", async () => {
    vi.useFakeTimers();
    const blob = new Blob(["recording"], { type: "audio/webm" });
    vi.spyOn(ToneSoundPort.prototype, "getRecordingBlob").mockReturnValue(blob);
    const putBlob = vi
      .spyOn(LocalStoragePort.prototype, "putBlob")
      .mockResolvedValue(undefined);
    const saveProject = vi
      .spyOn(LocalStoragePort.prototype, "saveProject")
      .mockResolvedValue(undefined);
    await mount(createElement("span", null));
    api?.dispatch({
      type: "addClip",
      clip: {
        id: "clip-persist-order",
        source: { kind: "recording", bufferId: "buffer-persist-order" },
        effects: [],
        color: "#ffffff",
        label: "Persistence test",
      },
    });

    await act(async () => {
      api?.save();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(saveProject).toHaveBeenCalledOnce();
    expect(putBlob).toHaveBeenCalledWith("buffer-persist-order", blob);
    expect(putBlob.mock.invocationCallOrder[0]).toBeLessThan(
      saveProject.mock.invocationCallOrder[0] ?? 0,
    );
    expect(saveProject.mock.calls[0]?.[1]).toBe(api?.store.getSnapshot());
  });

  it("does not publish a project index when a recording blob fails", async () => {
    vi.useFakeTimers();
    vi.spyOn(ToneSoundPort.prototype, "getRecordingBlob").mockReturnValue(
      new Blob(["recording"], { type: "audio/webm" }),
    );
    vi.spyOn(LocalStoragePort.prototype, "putBlob").mockRejectedValue(
      new Error("IndexedDB unavailable"),
    );
    const saveProject = vi.spyOn(LocalStoragePort.prototype, "saveProject");
    await mount(createElement("span", null));
    api?.dispatch({
      type: "addClip",
      clip: {
        id: "clip-failed-blob",
        source: { kind: "recording", bufferId: "buffer-failed-blob" },
        effects: [],
        color: "#ffffff",
        label: "Failed recording test",
      },
    });

    await act(async () => {
      api?.save();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector("#storage-notice")?.textContent).toContain(
      "can't save here",
    );
    expect(saveProject).not.toHaveBeenCalled();
  });

  it("does not warn on a fresh visit with working storage", async () => {
    vi.spyOn(AudioEngine.prototype, "start").mockResolvedValue(undefined);
    await mount(createElement(BootGate, { onStarted: vi.fn() }));
    await tapBoot();
    await act(async () => { api?.save(); });
    expect(container.querySelector("#storage-notice")).toBeNull();
  });

  it("keeps a dismissed blocked-storage warning dismissed while autosave retries", async () => {
    vi.useFakeTimers();
    const save = vi.spyOn(LocalStoragePort.prototype, "saveProject")
      .mockRejectedValue(new StorageError("unavailable", "storage denied"));
    await mount(createElement("span", null));
    await act(async () => { api?.save(); });
    expect(container.querySelector("#storage-notice")).not.toBeNull();
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#storage-notice button")?.click();
    });
    await act(async () => {
      api?.dispatch({ type: "setTempo", bpm: 129 });
      await vi.advanceTimersByTimeAsync(801);
    });
    expect(save.mock.calls.length).toBeGreaterThan(1);
    expect(container.querySelector("#storage-notice")).toBeNull();

    // Recovery ends the outage. A new failure must warn again.
    save.mockResolvedValueOnce(undefined);
    await act(async () => { api?.save(); });
    await act(async () => { api?.save(); });
    expect(container.querySelector("#storage-notice")).not.toBeNull();
  });

  it("the save warning names the failed operation and the browser's error", async () => {
    vi.spyOn(LocalStoragePort.prototype, "saveProject").mockRejectedValue(
      new StorageError("unavailable", "storage denied", {
        cause: new DOMException("private words", "SecurityError"),
      }),
    );
    await mount(createElement("span", null));
    await act(async () => { api?.save(); });
    const notice = container.querySelector("#storage-notice")?.textContent ?? "";
    expect(notice).toContain(
      "For grown-ups: save-project failed: StorageError (unavailable) → SecurityError (18)",
    );
    expect(notice).not.toContain("private words");
  });

  it("a cleanup failure after a successful save does not say the song wasn't kept", async () => {
    vi.spyOn(LocalStoragePort.prototype, "saveProject").mockResolvedValue(undefined);
    vi.spyOn(ToneSoundPort.prototype, "pruneRecordings").mockImplementation(() => {
      throw new Error("cleanup broke");
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await mount(createElement("span", null));
    await act(async () => { api?.save(); });
    expect(container.querySelector("#storage-notice")).toBeNull();
  });

  it("a rejected engine.start() leaves a working retry, not a dead button", async () => {
    const started = vi.fn();
    const start = vi
      .spyOn(AudioEngine.prototype, "start")
      .mockRejectedValue(new Error("AudioContext.resume blocked"));
    await mount(createElement(BootGate, { onStarted: started }));

    await tapBoot();

    expect(started).not.toHaveBeenCalled();
    expect(container.querySelector("#boot-oops")).not.toBeNull();
    // The regression this ticket exists for: the button must be alive again.
    expect(bootButton().disabled).toBe(false);
    expect(bootButton().textContent).toContain("TRY AGAIN");

    // ...and the retry must actually retry.
    start.mockResolvedValue(undefined);
    await tapBoot();
    expect(started).toHaveBeenCalledTimes(1);
    expect(container.querySelector("#boot-oops")).toBeNull();
  });

  it("a browser with no AudioContext fails legibly instead of hanging", async () => {
    const started = vi.fn();
    vi.stubGlobal("AudioContext", undefined);
    // Nothing should even try to start audio when the constructor is missing.
    const start = vi.spyOn(AudioEngine.prototype, "start");
    await mount(createElement(BootGate, { onStarted: started }));

    await tapBoot();

    expect(start).not.toHaveBeenCalled();
    expect(started).not.toHaveBeenCalled();
    expect(container.querySelector("#boot-oops")?.textContent).toContain("Oops");
    expect(bootButton().disabled).toBe(false);
  });

  it("unreachable storage still boots — it just says it can't save", async () => {
    const started = vi.fn();
    vi.spyOn(AudioEngine.prototype, "start").mockResolvedValue(undefined);
    // Safari private mode: reading works, writing throws.
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError");
    });
    await mount(createElement(BootGate, { onStarted: started }));

    await tapBoot();

    // Forgiving UX: a device that can't save is not a device that can't play.
    expect(started).toHaveBeenCalledTimes(1);
    const notice = container.querySelector("#storage-notice");
    expect(notice).not.toBeNull();
    expect(notice?.textContent).toContain("can't save");
  });

  it("a full device surfaces QuotaExceededError instead of swallowing it", async () => {
    vi.spyOn(LocalStoragePort.prototype, "saveProject").mockRejectedValue(
      new QuotaExceededError(),
    );
    await mount(createElement("span", null));
    expect(api).not.toBeNull();

    await act(async () => {
      api?.save();
    });

    const notice = container.querySelector("#storage-notice");
    expect(notice?.textContent).toContain("No more room!");

    // The kid can dismiss it and keep playing.
    await act(async () => {
      notice?.querySelector("button")?.click();
    });
    expect(container.querySelector("#storage-notice")).toBeNull();
  });

  it("stops re-arming autosave against a device it knows is full", async () => {
    // The debounce used to re-arm on every edit forever, retrying a write that
    // cannot succeed. Unbounded retry against a known-dead sink.
    const save = vi
      .spyOn(LocalStoragePort.prototype, "saveProject")
      .mockRejectedValue(new QuotaExceededError());
    await mount(createElement("span", null));
    expect(api).not.toBeNull();

    await act(async () => {
      api?.save();
    });
    expect(container.querySelector("#storage-notice")?.textContent).toContain("No more room!");
    const afterNotice = save.mock.calls.length;

    // Further edits must NOT queue more writes while the notice stands. The
    // debounce is 800ms of real time; wait past it.
    await act(async () => {
      api?.dispatch({ type: "setTempo", bpm: 128 });
      await new Promise((r) => setTimeout(r, 1200));
    });
    expect(save.mock.calls.length).toBe(afterNotice);
  });

  it("shows the parse layer's own words when a save can't be read", async () => {
    // S5 wrote kid-legible copy for an unreadable or too-new save and S6 made
    // loadProject throw it on a StorageError — but nothing put it on screen, so
    // a child got a blank project and no explanation. This is that last mile.
    vi.spyOn(LocalStoragePort.prototype, "listProjects").mockResolvedValue([
      { id: "p1", name: "Song", savedAt: 1 },
    ]);
    vi.spyOn(LocalStoragePort.prototype, "loadProject").mockRejectedValue(
      new StorageError("too-new", "saved by a newer build", {
        kidMessage: {
          title: "🚂 This song is too new for me!",
          body: "It was made with a newer ibeetkidz.",
        },
      }),
    );

    vi.spyOn(AudioEngine.prototype, "start").mockResolvedValue(undefined);
    await mount(createElement(BootGate, { onStarted: vi.fn() }));
    await tapBoot();

    const notice = container.querySelector("#storage-notice");
    expect(notice).not.toBeNull();
    // The SPECIFIC words, not the generic "I can't save here" fallback.
    expect(notice?.textContent).toContain("too new for me");
  });

  it("publishes a valid saved project even when one recording cannot decode", async () => {
    const started = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let saved = emptyProject("saved-with-corrupt-recording", "Still My Song");
    for (const [id, bufferId] of [
      ["good-before", "buffer-good-before"],
      ["corrupt", "buffer-corrupt"],
      ["good-after", "buffer-good-after"],
    ] as const) {
      saved = reduce(saved, {
        type: "addClip",
        clip: {
          id,
          source: { kind: "recording", bufferId },
          effects: [],
          color: "#ffffff",
          label: id,
        },
      });
    }
    vi.spyOn(LocalStoragePort.prototype, "listProjects").mockResolvedValue([
      { id: saved.id, name: saved.name, savedAt: 1 },
    ]);
    vi.spyOn(LocalStoragePort.prototype, "loadProject").mockResolvedValue(saved);
    vi.spyOn(LocalStoragePort.prototype, "getBlob").mockResolvedValue(
      new Blob(["recording"], { type: "audio/webm" }),
    );
    const publishedProjectIdsAtHydration: string[] = [];
    const rehydrate = vi
      .spyOn(ToneSoundPort.prototype, "rehydrate")
      .mockImplementation(async (bufferId) => {
        publishedProjectIdsAtHydration.push(api?.store.getSnapshot().present.id ?? "missing");
        if (bufferId === "buffer-corrupt") {
          throw new DOMException("could not decode audio", "EncodingError");
        }
      });
    vi.spyOn(AudioEngine.prototype, "start").mockResolvedValue(undefined);
    await mount(createElement(BootGate, { onStarted: started }));

    await tapBoot();

    expect(started).toHaveBeenCalledOnce();
    const restored = api?.store.getSnapshot().present;
    expect(restored?.id).toBe(saved.id);
    expect(Object.keys(restored?.clips ?? {})).toEqual([
      "good-before",
      "corrupt",
      "good-after",
    ]);
    expect(rehydrate.mock.calls.map(([bufferId]) => bufferId)).toEqual([
      "buffer-good-before",
      "buffer-corrupt",
      "buffer-good-after",
    ]);
    expect(publishedProjectIdsAtHydration).toEqual([
      saved.id,
      saved.id,
      saved.id,
    ]);
    expect(warn).toHaveBeenCalledWith(
      "could not hydrate recording buffer-corrupt",
      expect.any(DOMException),
    );
    expect(container.querySelector("#storage-notice")?.textContent).toContain(
      "recorded sounds couldn't wake up",
    );
  });

  it("skips redundant putBlob writes and prunes dropped recordings after saving", async () => {
    const blob = new Blob(["recording"], { type: "audio/webm" });
    vi.spyOn(ToneSoundPort.prototype, "getRecordingBlob").mockImplementation((id) =>
      id === "buffer-dedup" ? blob : null,
    );
    const prune = vi.spyOn(ToneSoundPort.prototype, "pruneRecordings");
    const putBlob = vi.spyOn(LocalStoragePort.prototype, "putBlob").mockResolvedValue(undefined);
    const saveProject = vi.spyOn(LocalStoragePort.prototype, "saveProject").mockResolvedValue(undefined);
    await mount(createElement("span", null));

    api?.dispatch({
      type: "addClip",
      clip: {
        id: "clip-dedup",
        source: { kind: "recording", bufferId: "buffer-dedup" },
        effects: [],
        color: "#ffffff",
        label: "Dedup test",
      },
    });
    await act(async () => {
      api?.save();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(putBlob).toHaveBeenCalledTimes(1);
    expect(putBlob).toHaveBeenCalledWith("buffer-dedup", blob);
    expect(saveProject).toHaveBeenCalledTimes(1);
    expect(prune).toHaveBeenCalledTimes(1);

    api?.dispatch({ type: "setTempo", bpm: 132 });
    await act(async () => {
      api?.save();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(putBlob).toHaveBeenCalledTimes(1);
    expect(saveProject).toHaveBeenCalledTimes(2);
  });

  it("reclaims orphaned blobs and retries putBlob when IndexedDB hits quota", async () => {
    const blob = new Blob(["recording"], { type: "audio/webm" });
    vi.spyOn(ToneSoundPort.prototype, "getRecordingBlob").mockImplementation((id) =>
      id === "buffer-quota-retry" ? blob : null,
    );
    const reclaim = vi.spyOn(LocalStoragePort.prototype, "reclaimBlobs").mockResolvedValue(undefined);
    const putBlob = vi
      .spyOn(LocalStoragePort.prototype, "putBlob")
      .mockRejectedValueOnce(new QuotaExceededError("full"))
      .mockResolvedValueOnce(undefined);
    const saveProject = vi.spyOn(LocalStoragePort.prototype, "saveProject").mockResolvedValue(undefined);
    await mount(createElement("span", null));

    api?.dispatch({
      type: "addClip",
      clip: {
        id: "clip-quota-retry",
        source: { kind: "recording", bufferId: "buffer-quota-retry" },
        effects: [],
        color: "#ffffff",
        label: "Quota retry",
      },
    });
    await act(async () => {
      api?.save();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(reclaim).toHaveBeenCalledOnce();
    expect(putBlob).toHaveBeenCalledTimes(2);
    expect(saveProject).toHaveBeenCalledOnce();
    expect(container.querySelector("#storage-notice")).toBeNull();
  });

  it("re-arms autosave after dismissing a full-device warning with unsaved changes", async () => {
    vi.useFakeTimers();
    const saveProject = vi
      .spyOn(LocalStoragePort.prototype, "saveProject")
      .mockRejectedValueOnce(new QuotaExceededError())
      .mockResolvedValueOnce(undefined);
    await mount(createElement("span", null));

    await act(async () => {
      api?.save();
    });
    expect(container.querySelector("#storage-notice")?.textContent).toContain("No more room!");

    await act(async () => {
      container.querySelector<HTMLButtonElement>("#storage-notice button")?.click();
    });
    expect(container.querySelector("#storage-notice")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(801);
    });
    expect(saveProject).toHaveBeenCalledTimes(2);
  });

  it("surfaces a gentle notice when a persisted recording blob is missing on boot", async () => {
    const started = vi.fn();
    let saved = emptyProject("saved-missing-blob", "Missing Voice");
    saved = reduce(saved, {
      type: "addClip",
      clip: {
        id: "missing-clip",
        source: { kind: "recording", bufferId: "buffer-missing" },
        effects: [],
        color: "#ffffff",
        label: "Missing clip",
      },
    });
    vi.spyOn(LocalStoragePort.prototype, "listProjects").mockResolvedValue([
      { id: saved.id, name: saved.name, savedAt: 1 },
    ]);
    vi.spyOn(LocalStoragePort.prototype, "loadProject").mockResolvedValue(saved);
    vi.spyOn(LocalStoragePort.prototype, "getBlob").mockResolvedValue(null);
    vi.spyOn(AudioEngine.prototype, "start").mockResolvedValue(undefined);

    await mount(createElement(BootGate, { onStarted: started }));
    await tapBoot();

    expect(started).toHaveBeenCalledOnce();
    expect(container.querySelector("#storage-notice")?.textContent).toContain(
      "recorded sounds couldn't wake up",
    );
  });

  it("prunes recordings against the live store so a take added mid-save is never dropped", async () => {
    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    vi.spyOn(LocalStoragePort.prototype, "putBlob").mockResolvedValue(undefined);
    vi.spyOn(LocalStoragePort.prototype, "saveProject").mockImplementation(() => saveGate);
    const prune = vi.spyOn(ToneSoundPort.prototype, "pruneRecordings");
    await mount(createElement("span", null));

    await act(async () => {
      api?.save();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Kid finishes a new take while the earlier save is still awaiting IndexedDB/localStorage.
    api?.dispatch({
      type: "addClip",
      clip: {
        id: "clip-mid-save",
        source: { kind: "recording", bufferId: "buffer-mid-save" },
        effects: [],
        color: "#ffffff",
        label: "Mid-save take",
      },
    });

    await act(async () => {
      releaseSave();
      await Promise.resolve();
      await Promise.resolve();
    });

    const retained = prune.mock.calls.at(-1)?.[0];
    expect(retained?.has("buffer-mid-save")).toBe(true);
  });
});
