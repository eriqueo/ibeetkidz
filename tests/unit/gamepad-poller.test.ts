import { describe, expect, it } from "vitest";
import {
  GamepadPoller,
  anyGamepadButtonPressed,
  type GamepadLike,
} from "../../src/game/input/gamepad-poller";

function makePad(opts: {
  pressed?: number[];
  axes?: number[];
  connected?: boolean;
} = {}): GamepadLike {
  const buttons = Array.from({ length: 16 }, (_, idx) => ({
    pressed: opts.pressed?.includes(idx) ?? false,
    value: opts.pressed?.includes(idx) ? 1 : 0,
  }));
  return {
    connected: opts.connected ?? true,
    buttons,
    axes: opts.axes ?? [0, 0, 0, 0],
  };
}

describe("gamepad-poller", () => {
  it("detects any pressed button for zero-click BootGate wake", () => {
    expect(anyGamepadButtonPressed(null)).toBe(false);
    expect(anyGamepadButtonPressed([makePad()])).toBe(false);
    expect(anyGamepadButtonPressed([makePad({ pressed: [3], connected: false })])).toBe(false);
    expect(anyGamepadButtonPressed([null, makePad({ pressed: [0] })])).toBe(true);
  });

  it("emits discrete button edges once per press and confirm-up on release", () => {
    const poller = new GamepadPoller();

    const p1 = poller.poll([makePad({ pressed: [0, 2, 5, 9] })], 100);
    expect(p1.connected).toBe(true);
    expect(p1.confirmHeld).toBe(true);
    expect(p1.actions).toEqual([
      { type: "confirm-down" },
      { type: "undo" },
      { type: "next" },
      { type: "play" },
    ]);

    // Holding same buttons emits no duplicate triggers.
    const p2 = poller.poll([makePad({ pressed: [0, 2, 5, 9] })], 200);
    expect(p2.confirmHeld).toBe(true);
    expect(p2.actions).toEqual([]);

    // Releasing A emits confirm-up; pressing B/Y/L1 triggers once.
    const p3 = poller.poll([makePad({ pressed: [1, 3, 4] })], 250);
    expect(p3.confirmHeld).toBe(false);
    expect(p3.actions).toEqual([
      { type: "confirm-up" },
      { type: "back" },
      { type: "redo" },
      { type: "prev" },
    ]);
  });

  it("repeats D-pad and left-stick navigation cleanly after initial delay", () => {
    const poller = new GamepadPoller({ repeatDelayMs: 300, repeatIntervalMs: 100 });

    expect(poller.poll([makePad({ axes: [0.8, 0.1, 0, 0] })], 0).actions).toEqual([
      { type: "nav", dir: "right" },
    ]);
    // Before 300ms delay: no repeat.
    expect(poller.poll([makePad({ axes: [0.8, 0.1, 0, 0] })], 250).actions).toEqual([]);
    // At 300ms: first repeat.
    expect(poller.poll([makePad({ axes: [0.8, 0.1, 0, 0] })], 300).actions).toEqual([
      { type: "nav", dir: "right" },
    ]);
    // At 400ms: second repeat.
    expect(poller.poll([makePad({ axes: [0.8, 0.1, 0, 0] })], 400).actions).toEqual([
      { type: "nav", dir: "right" },
    ]);
    // Changing to D-pad down fires immediately and resets timer.
    expect(poller.poll([makePad({ pressed: [13] })], 420).actions).toEqual([
      { type: "nav", dir: "down" },
    ]);
  });

  it("releases held confirm cleanly if the gamepad disconnects", () => {
    const poller = new GamepadPoller();
    poller.poll([makePad({ pressed: [0] })], 10);
    const disconnected = poller.poll([null], 50);
    expect(disconnected.connected).toBe(false);
    expect(disconnected.confirmHeld).toBe(false);
    expect(disconnected.actions).toEqual([{ type: "confirm-up" }]);
  });

  it("exposes scaled analog sticks past the inner deadzone", () => {
    const poller = new GamepadPoller({ analogDeadzone: 0.2 });
    const idle = poller.poll([makePad({ axes: [0.05, -0.05, 0.1, 0.1] })], 0);
    expect(idle.leftStick.active).toBe(false);
    expect(idle.rightStick.active).toBe(false);

    const tilted = poller.poll([makePad({ axes: [0, 0, 0.6, -0.6] })], 10);
    expect(tilted.rightStick.active).toBe(true);
    expect(tilted.rightStick.x).toBeGreaterThan(0);
    expect(tilted.rightStick.y).toBeLessThan(0);
  });
});
