/**
 * Pure Web Gamepad API state tracker and edge/repeat detector.
 *
 * Intentionally DOM- and Phaser-free so unit tests can simulate thumbsticks,
 * D-pad repeats, shoulder bumpers, and disconnects with plain numbers.
 */
import type { NavDir } from "./spatial-focus.ts";

export interface GamepadButtonLike {
  pressed: boolean;
  value?: number;
}

export interface GamepadLike {
  index?: number;
  connected?: boolean;
  buttons: readonly (GamepadButtonLike | null | undefined)[];
  axes: readonly number[];
}

export type GamepadAction =
  | { type: "nav"; dir: NavDir }
  | { type: "confirm-down" }
  | { type: "confirm-up" }
  | { type: "back" }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "prev" }
  | { type: "next" }
  | { type: "play" };

export interface StickVector {
  x: number;
  y: number;
  active: boolean;
}

export interface GamepadPollResult {
  connected: boolean;
  actions: GamepadAction[];
  confirmHeld: boolean;
  leftStick: StickVector;
  rightStick: StickVector;
}

export interface GamepadPollerOptions {
  /** Threshold for discrete menu navigation on the left stick. Default 0.45. */
  navDeadzone?: number;
  /** Threshold for continuous XY control on either stick. Default 0.16. */
  analogDeadzone?: number;
  /** Delay before held D-pad / stick repeats, in ms. Default 340. */
  repeatDelayMs?: number;
  /** Interval between repeated navigation ticks while held, in ms. Default 130. */
  repeatIntervalMs?: number;
}

const BTN_A = 0;
const BTN_B = 1;
const BTN_X = 2;
const BTN_Y = 3;
const BTN_L1 = 4;
const BTN_R1 = 5;
const BTN_START = 9;
const BTN_DPAD_UP = 12;
const BTN_DPAD_DOWN = 13;
const BTN_DPAD_LEFT = 14;
const BTN_DPAD_RIGHT = 15;

function buttonDown(pad: GamepadLike, index: number): boolean {
  const btn = pad.buttons[index];
  if (!btn) return false;
  return Boolean(btn.pressed) || (typeof btn.value === "number" && btn.value > 0.5);
}

function readStick(axes: readonly number[], xIdx: number, yIdx: number, deadzone: number): StickVector {
  const rawX = axes[xIdx] ?? 0;
  const rawY = axes[yIdx] ?? 0;
  const mag = Math.hypot(rawX, rawY);
  if (mag < deadzone) {
    return { x: 0, y: 0, active: false };
  }
  const scaled = Math.min(1, (mag - deadzone) / (1 - deadzone));
  const factor = scaled / mag;
  return {
    x: Math.max(-1, Math.min(1, rawX * factor)),
    y: Math.max(-1, Math.min(1, rawY * factor)),
    active: true,
  };
}

function hasAnyInput(pad: GamepadLike, navDeadzone: number): boolean {
  for (let i = 0; i < pad.buttons.length; i += 1) {
    if (buttonDown(pad, i)) return true;
  }
  for (let i = 0; i < Math.min(4, pad.axes.length); i += 1) {
    if (Math.abs(pad.axes[i] ?? 0) >= navDeadzone) return true;
  }
  return false;
}

export function anyGamepadButtonPressed(
  gamepads: readonly (GamepadLike | null | undefined)[] | null | undefined,
): boolean {
  if (!gamepads) return false;
  for (const pad of gamepads) {
    if (!pad || pad.connected === false) continue;
    for (let i = 0; i < pad.buttons.length; i += 1) {
      if (buttonDown(pad, i)) return true;
    }
  }
  return false;
}

export class GamepadPoller {
  private readonly navDeadzone: number;
  private readonly analogDeadzone: number;
  private readonly repeatDelayMs: number;
  private readonly repeatIntervalMs: number;

  private prevButtons = new Map<number, boolean>();
  private heldDir: NavDir | null = null;
  private heldSinceMs = 0;
  private nextRepeatMs = 0;

  constructor(opts: GamepadPollerOptions = {}) {
    this.navDeadzone = opts.navDeadzone ?? 0.45;
    this.analogDeadzone = opts.analogDeadzone ?? 0.16;
    this.repeatDelayMs = opts.repeatDelayMs ?? 340;
    this.repeatIntervalMs = opts.repeatIntervalMs ?? 130;
  }

  reset(): GamepadAction[] {
    const actions: GamepadAction[] = [];
    if (this.prevButtons.get(BTN_A)) {
      actions.push({ type: "confirm-up" });
    }
    this.prevButtons.clear();
    this.heldDir = null;
    this.heldSinceMs = 0;
    this.nextRepeatMs = 0;
    return actions;
  }

  poll(
    gamepads: readonly (GamepadLike | null | undefined)[] | null | undefined,
    nowMs = 0,
  ): GamepadPollResult {
    const pad = this.pickPad(gamepads);
    if (!pad) {
      const actions = this.reset();
      return {
        connected: false,
        actions,
        confirmHeld: false,
        leftStick: { x: 0, y: 0, active: false },
        rightStick: { x: 0, y: 0, active: false },
      };
    }

    const actions: GamepadAction[] = [];

    const edge = (idx: number): { down: boolean; pressedEdge: boolean; releasedEdge: boolean } => {
      const down = buttonDown(pad, idx);
      const prev = this.prevButtons.get(idx) ?? false;
      this.prevButtons.set(idx, down);
      return { down, pressedEdge: down && !prev, releasedEdge: !down && prev };
    };

    const a = edge(BTN_A);
    if (a.pressedEdge) actions.push({ type: "confirm-down" });
    if (a.releasedEdge) actions.push({ type: "confirm-up" });

    if (edge(BTN_B).pressedEdge) actions.push({ type: "back" });
    if (edge(BTN_X).pressedEdge) actions.push({ type: "undo" });
    if (edge(BTN_Y).pressedEdge) actions.push({ type: "redo" });
    if (edge(BTN_L1).pressedEdge) actions.push({ type: "prev" });
    if (edge(BTN_R1).pressedEdge) actions.push({ type: "next" });
    if (edge(BTN_START).pressedEdge) actions.push({ type: "play" });

    const navDir = this.resolveNavDir(pad);
    if (navDir === null) {
      this.heldDir = null;
      this.heldSinceMs = 0;
      this.nextRepeatMs = 0;
    } else if (navDir !== this.heldDir) {
      this.heldDir = navDir;
      this.heldSinceMs = nowMs;
      this.nextRepeatMs = nowMs + this.repeatDelayMs;
      actions.push({ type: "nav", dir: navDir });
    } else if (nowMs >= this.nextRepeatMs && nowMs > this.heldSinceMs) {
      this.nextRepeatMs = nowMs + this.repeatIntervalMs;
      actions.push({ type: "nav", dir: navDir });
    }

    return {
      connected: true,
      actions,
      confirmHeld: a.down,
      leftStick: readStick(pad.axes, 0, 1, this.analogDeadzone),
      rightStick: readStick(pad.axes, 2, 3, this.analogDeadzone),
    };
  }

  private pickPad(
    gamepads: readonly (GamepadLike | null | undefined)[] | null | undefined,
  ): GamepadLike | null {
    if (!gamepads) return null;
    let firstConnected: GamepadLike | null = null;
    for (const pad of gamepads) {
      if (!pad || pad.connected === false) continue;
      if (!firstConnected) firstConnected = pad;
      if (hasAnyInput(pad, this.navDeadzone)) return pad;
    }
    return firstConnected;
  }

  private resolveNavDir(pad: GamepadLike): NavDir | null {
    if (buttonDown(pad, BTN_DPAD_UP)) return "up";
    if (buttonDown(pad, BTN_DPAD_DOWN)) return "down";
    if (buttonDown(pad, BTN_DPAD_LEFT)) return "left";
    if (buttonDown(pad, BTN_DPAD_RIGHT)) return "right";

    const ax = pad.axes[0] ?? 0;
    const ay = pad.axes[1] ?? 0;
    const absX = Math.abs(ax);
    const absY = Math.abs(ay);
    if (absX < this.navDeadzone && absY < this.navDeadzone) return null;
    if (absX >= absY) {
      return ax < 0 ? "left" : "right";
    }
    return ay < 0 ? "up" : "down";
  }
}
