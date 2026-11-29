import { describe, expect, it, vi } from "vitest";
import { bindRelease } from "../../src/game/press.ts";

class FakeHit {
  private listeners = new Map<string, Array<(arg?: unknown) => void>>();

  on(event: string, fn: (arg?: unknown) => void): this {
    const list = this.listeners.get(event) ?? [];
    list.push(fn);
    this.listeners.set(event, list);
    return this;
  }

  emit(event: string, arg?: unknown): void {
    for (const fn of this.listeners.get(event) ?? []) fn(arg);
  }
}

describe("bindRelease", () => {
  it("fires once after an armed press and matching release, with press feedback", () => {
    const hit = new FakeHit();
    const onPress = vi.fn();
    const feedback = vi.fn();
    bindRelease(hit as never, onPress, feedback);

    const p1 = { id: 1, wasCanceled: false };
    hit.emit("pointerdown", p1);
    expect(feedback).toHaveBeenLastCalledWith(true);
    expect(onPress).not.toHaveBeenCalled();

    hit.emit("pointerup", p1);
    expect(feedback).toHaveBeenLastCalledWith(false);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("ignores stray pointerup without prior pointerdown (no modal click-through leak)", () => {
    const hit = new FakeHit();
    const onPress = vi.fn();
    const feedback = vi.fn();
    bindRelease(hit as never, onPress, feedback);

    hit.emit("pointerup", { id: 1, wasCanceled: false });
    expect(onPress).not.toHaveBeenCalled();
    expect(feedback).not.toHaveBeenCalled();
  });

  it("cancels release when pointer leaves before lifting or when event wasCanceled", () => {
    const hit = new FakeHit();
    const onPress = vi.fn();
    const feedback = vi.fn();
    bindRelease(hit as never, onPress, feedback);

    const p1 = { id: 1, wasCanceled: false };
    hit.emit("pointerdown", p1);
    hit.emit("pointerout", p1);
    expect(feedback).toHaveBeenLastCalledWith(false);
    hit.emit("pointerup", p1);
    expect(onPress).not.toHaveBeenCalled();

    const p2 = { id: 2, wasCanceled: true };
    hit.emit("pointerdown", p2);
    hit.emit("pointerup", p2);
    expect(feedback).toHaveBeenLastCalledWith(false);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("ignores secondary pointers mid-gesture and supports external cancel then re-arm", () => {
    const hit = new FakeHit();
    const onPress = vi.fn();
    const feedback = vi.fn();
    const cancel = bindRelease(hit as never, onPress, feedback);

    const p1 = { id: 1, wasCanceled: false };
    const p2 = { id: 2, wasCanceled: false };
    hit.emit("pointerdown", p1);
    hit.emit("pointerdown", p2);
    hit.emit("pointerout", p2);
    hit.emit("pointerup", p2);
    expect(onPress).not.toHaveBeenCalled();

    cancel();
    expect(feedback).toHaveBeenLastCalledWith(false);
    hit.emit("pointerup", p1);
    expect(onPress).not.toHaveBeenCalled();

    hit.emit("pointerdown", p2);
    hit.emit("pointerup", p2);
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
