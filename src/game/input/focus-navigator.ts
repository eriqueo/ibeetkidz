/**
 * Universal keyboard + Web Gamepad focus navigator across all Phaser scenes.
 *
 * Keeps mouse and touch untouched: focus stays invisible on boot and hides
 * immediately on real pointerdown or intentional mouse movement (> 12 px).
 * Pressing navigation keys, Enter/Space, Tab, or any Gamepad control wakes the
 * high-contrast golden-brass focus ring and drives Phaser controls in-place.
 */
import Phaser from "phaser";
import { EventBus } from "../EventBus.ts";
import { GamepadPoller } from "./gamepad-poller.ts";
import {
  pickInitialFocus,
  pickNextFocus,
  pickTabFocus,
  type FocusCandidate,
  type FocusRect,
  type NavDir,
} from "./spatial-focus.ts";

export interface FocusState {
  active: boolean;
  grabbed: boolean;
  sceneKey: string | null;
  targetName: string | null;
  rect: FocusRect | null;
  candidateCount: number;
  trappedByBackdrop: boolean;
}

export interface FocusController {
  destroy(): void;
  getState(): FocusState;
}

interface FocusAdjustHook {
  step(delta: number): void;
}

interface FocusXyPadHook {
  setPadCursor(nx: number, ny: number, active: boolean): void;
  nudgePadCursor(dx: number, dy: number, active: boolean): void;
  stepWave(delta: -1 | 1): void;
  selectWaveIndex(idx: number): void;
}

type SyntheticPointer = Phaser.Input.Pointer & { wasCanceled: boolean };

const RING_NAME = "__focus-ring-overlay__";
const RING_DEPTH = 999999;
const MOUSE_WAKE_PX = 12;

function makeSyntheticPointer(scene: Phaser.Scene, rect: FocusRect, isDown: boolean): SyntheticPointer {
  const cx = rect.x + rect.width * 0.5;
  const cy = rect.y + rect.height * 0.5;
  return {
    id: 1,
    wasCanceled: false,
    isDown,
    x: cx,
    y: cy,
    worldX: cx,
    worldY: cy,
    button: 0,
    buttons: isDown ? 1 : 0,
    positionToCamera: () => {
      const cam = scene.cameras?.main;
      if (cam) {
        return new Phaser.Math.Vector2(cx, cy);
      }
      return new Phaser.Math.Vector2(cx, cy);
    },
  } as unknown as SyntheticPointer;
}

function isObjectVisible(obj: Phaser.GameObjects.GameObject): boolean {
  if ("visible" in obj && !(obj as unknown as { visible: boolean }).visible) return false;
  if ("alpha" in obj && (obj as unknown as { alpha: number }).alpha <= 0.01) return false;
  return true;
}

function isRectLike(val: unknown): val is FocusRect {
  if (!val || typeof val !== "object") return false;
  const r = val as Partial<FocusRect>;
  return (
    typeof r.x === "number" &&
    typeof r.y === "number" &&
    typeof r.width === "number" &&
    typeof r.height === "number"
  );
}

function extractFocusRect(obj: Phaser.GameObjects.GameObject): FocusRect | null {
  const input = (obj as { input?: Phaser.Types.Input.InteractiveObject | null }).input;
  if (!input || !input.enabled) return null;

  if (
    obj instanceof Phaser.GameObjects.Container ||
    (input.customHitArea && isRectLike(input.hitArea))
  ) {
    if (isRectLike(input.hitArea) && "getWorldTransformMatrix" in obj) {
      const r = input.hitArea;
      const ox =
        !(obj instanceof Phaser.GameObjects.Container) &&
        "displayOriginX" in obj &&
        typeof (obj as { displayOriginX?: number }).displayOriginX === "number"
          ? (obj as { displayOriginX: number }).displayOriginX
          : 0;
      const oy =
        !(obj instanceof Phaser.GameObjects.Container) &&
        "displayOriginY" in obj &&
        typeof (obj as { displayOriginY?: number }).displayOriginY === "number"
          ? (obj as { displayOriginY: number }).displayOriginY
          : 0;
      const m = (obj as unknown as Phaser.GameObjects.Components.Transform).getWorldTransformMatrix();
      const corners = [
        m.transformPoint(r.x - ox, r.y - oy),
        m.transformPoint(r.x + r.width - ox, r.y - oy),
        m.transformPoint(r.x + r.width - ox, r.y + r.height - oy),
        m.transformPoint(r.x - ox, r.y + r.height - oy),
      ];
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (const p of corners) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      const w = maxX - minX;
      const h = maxY - minY;
      if (!Number.isFinite(w) || !Number.isFinite(h) || w < 2 || h < 2) return null;
      return { x: minX, y: minY, width: w, height: h };
    }
  }

  if ("getBounds" in obj && typeof (obj as { getBounds: () => Phaser.Geom.Rectangle }).getBounds === "function") {
    const b = (obj as unknown as Phaser.GameObjects.Components.GetBounds).getBounds();
    if (!Number.isFinite(b.width) || !Number.isFinite(b.height) || b.width < 2 || b.height < 2) {
      return null;
    }
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  }

  return null;
}

function describeTarget(obj: Phaser.GameObjects.GameObject): string {
  const custom = obj.getData?.("focusName");
  if (typeof custom === "string" && custom.length > 0) return custom;
  if (obj.name && obj.name.length > 0) return obj.name;
  if (obj instanceof Phaser.GameObjects.Container) {
    for (const child of obj.list) {
      if (child.name && child.name.length > 0) return child.name;
      if ("text" in child && typeof (child as { text?: unknown }).text === "string") {
        const text = ((child as { text: string }).text).trim();
        if (text.length > 0) return text;
      }
    }
  }
  if ("text" in obj && typeof (obj as { text?: unknown }).text === "string") {
    const text = ((obj as { text: string }).text).trim();
    if (text.length > 0) return text;
  }
  return obj.type || "control";
}

function isDomModalBlocking(eventTarget: EventTarget | null): boolean {
  if (document.getElementById("boot-gate") !== null) return true;
  if (document.getElementById("storage-notice") !== null) return true;
  if (eventTarget instanceof HTMLElement) {
    const tag = eventTarget.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  }
  return false;
}

export function attachFocusNavigator(game: Phaser.Game): FocusController {
  let destroyed = false;
  let active = false;
  let grabbed = false;
  let currentTarget: Phaser.GameObjects.GameObject | null = null;
  let pressedTarget: Phaser.GameObjects.GameObject | null = null;
  let pressedPointer: SyntheticPointer | null = null;
  let xyHeldByConfirm = false;
  let padDrivenByStick = false;

  let lastMouseX: number | null = null;
  let lastMouseY: number | null = null;

  let lastRingScene: Phaser.Scene | null = null;
  let lastRingSig = "";

  const poller = new GamepadPoller();
  let lastFrameMs = performance.now();
  let rafId = 0;

  const findForegroundScene = (): Phaser.Scene | null => {
    const scenes = game.scene?.getScenes(true) ?? [];
    for (let i = scenes.length - 1; i >= 0; i -= 1) {
      const s = scenes[i]!;
      if (!s.scene.isVisible()) continue;
      if (s.scene.key === "BackgroundScene") continue;
      return s;
    }
    return null;
  };

  const scanScene = (scene: Phaser.Scene | null): {
    scene: Phaser.Scene | null;
    candidates: FocusCandidate<Phaser.GameObjects.GameObject>[];
    topBackdrop: Phaser.GameObjects.GameObject | null;
    magicPad: FocusXyPadHook | null;
  } => {
    if (!scene || !scene.children) {
      return { scene: null, candidates: [], topBackdrop: null, magicPad: null };
    }
    scene.children.depthSort();
    const ordered: Phaser.GameObjects.GameObject[] = [];
    const walk = (list: Phaser.GameObjects.GameObject[]): void => {
      for (const obj of list) {
        if (obj.name === RING_NAME) continue;
        if (!isObjectVisible(obj)) continue;
        ordered.push(obj);
        if (obj instanceof Phaser.GameObjects.Container) {
          walk(obj.list);
        }
      }
    };
    walk(scene.children.list);

    let lastBackdropIdx = -1;
    let topBackdrop: Phaser.GameObjects.GameObject | null = null;
    for (let i = 0; i < ordered.length; i += 1) {
      const obj = ordered[i]!;
      const input = (obj as { input?: { enabled?: boolean } | null }).input;
      if (obj.getData?.("focusBackdrop") === true && input?.enabled) {
        lastBackdropIdx = i;
        topBackdrop = obj;
      }
    }

    const scope = lastBackdropIdx >= 0 ? ordered.slice(lastBackdropIdx + 1) : ordered;
    const viewW = scene.scale?.gameSize?.width ?? 2560;
    const viewH = scene.scale?.gameSize?.height ?? 1440;
    const minWorldX = -16;
    const minWorldY = -16;
    const maxWorldX = viewW + 16;
    const maxWorldY = viewH + 16;

    const candidates: FocusCandidate<Phaser.GameObjects.GameObject>[] = [];
    let magicPad: FocusXyPadHook | null = null;

    for (const obj of scope) {
      if (obj.getData?.("focusKind") === "xy-pad" && !magicPad) {
        magicPad = (obj.getData("focusXyPad") as FocusXyPadHook | undefined) ?? null;
      }
      if (obj.getData?.("focusBackdrop") === true) continue;
      if (obj.getData?.("focusSkip") === true) continue;
      if (obj.getData?.("focusDisabled") === true) continue;
      const rect = extractFocusRect(obj);
      if (!rect) continue;
      if (
        rect.x + rect.width <= minWorldX ||
        rect.y + rect.height <= minWorldY ||
        rect.x >= maxWorldX ||
        rect.y >= maxWorldY
      ) {
        continue;
      }
      candidates.push({ target: obj, rect });
    }

    return { scene, candidates, topBackdrop, magicPad };
  };

  const clearRingOnScene = (scene: Phaser.Scene | null): void => {
    if (!scene || !scene.children) return;
    const existing = scene.children.getByName(RING_NAME) as Phaser.GameObjects.Graphics | null;
    if (existing) {
      existing.clear().setVisible(false);
    }
  };

  const renderRing = (
    scene: Phaser.Scene | null,
    targetRect: FocusRect | null,
  ): void => {
    if (lastRingScene && lastRingScene !== scene) {
      clearRingOnScene(lastRingScene);
      lastRingScene = null;
      lastRingSig = "";
    }
    if (!active || !scene || !targetRect) {
      clearRingOnScene(scene);
      lastRingSig = "";
      return;
    }

    let gfx = scene.children.getByName(RING_NAME) as Phaser.GameObjects.Graphics | null;
    if (!gfx) {
      gfx = scene.add.graphics().setName(RING_NAME).setDepth(RING_DEPTH);
    }
    const camZoom = scene.cameras?.main?.zoom ?? 1;
    const z = camZoom > 0 ? camZoom : 1;
    const sig = `${scene.scene.key}:${Math.round(targetRect.x)}:${Math.round(targetRect.y)}:${Math.round(targetRect.width)}:${Math.round(targetRect.height)}:${grabbed ? 1 : 0}:${z.toFixed(3)}`;
    if (sig === lastRingSig && gfx.visible) return;
    lastRingSig = sig;
    lastRingScene = scene;

    const pad = (grabbed ? 6 : 4) / z;
    const rx = targetRect.x - pad;
    const ry = targetRect.y - pad;
    const rw = targetRect.width + pad * 2;
    const rh = targetRect.height + pad * 2;
    const radius = Math.min(12 / z, rw * 0.25, rh * 0.25);

    gfx.setDepth(RING_DEPTH).setVisible(true).clear();
    gfx.lineStyle((grabbed ? 7 : 6) / z, 0x1a1210, 0.92);
    gfx.strokeRoundedRect(rx, ry, rw, rh, radius);
    gfx.lineStyle((grabbed ? 4.5 : 3.5) / z, grabbed ? 0xff9f1c : 0xffd166, 1);
    gfx.strokeRoundedRect(rx, ry, rw, rh, radius);

    if (grabbed) {
      const pip = 4 / z;
      gfx.fillStyle(0xff9f1c, 1);
      gfx.fillCircle(rx - pip * 1.4, ry + rh * 0.5, pip);
      gfx.fillCircle(rx + rw + pip * 1.4, ry + rh * 0.5, pip);
    }
  };

  const releasePressedTarget = (): void => {
    const target = pressedTarget;
    const pointer = pressedPointer;
    pressedTarget = null;
    pressedPointer = null;
    if (xyHeldByConfirm) {
      xyHeldByConfirm = false;
      const xyPad = target?.getData?.("focusXyPad") as FocusXyPadHook | undefined;
      if (target?.scene) xyPad?.nudgePadCursor(0, 0, false);
      return;
    }
    if (target && pointer && target.scene) {
      pointer.isDown = false;
      pointer.buttons = 0;
      target.emit("pointerup", pointer);
    }
  };

  const deactivate = (): void => {
    releasePressedTarget();
    if (!active && !grabbed) return;
    active = false;
    grabbed = false;
    currentTarget = null;
    clearRingOnScene(lastRingScene);
    clearRingOnScene(findForegroundScene());
    lastRingSig = "";
  };

  const ensureFocus = (scan: ReturnType<typeof scanScene>): FocusCandidate<Phaser.GameObjects.GameObject> | null => {
    if (scan.candidates.length === 0) {
      currentTarget = null;
      grabbed = false;
      return null;
    }
    if (currentTarget) {
      const existing = scan.candidates.find((c) => c.target === currentTarget);
      if (existing) return existing;
    }
    grabbed = false;
    const picked = pickInitialFocus(scan.candidates);
    currentTarget = picked?.target ?? null;
    return picked;
  };

  const activate = (): void => {
    if (!active) {
      active = true;
      lastMouseX = null;
      lastMouseY = null;
    }
  };

  const handleNav = (dir: NavDir): void => {
    activate();
    const scan = scanScene(findForegroundScene());
    const cur = ensureFocus(scan);
    if (!cur) return;

    if (xyHeldByConfirm) {
      const xyPad = cur.target.getData?.("focusXyPad") as FocusXyPadHook | undefined;
      if (xyPad) {
        const dx = dir === "left" ? -0.06 : dir === "right" ? 0.06 : 0;
        const dy = dir === "up" ? -0.06 : dir === "down" ? 0.06 : 0;
        xyPad.nudgePadCursor(dx, dy, true);
        return;
      }
    }

    if (grabbed) {
      const adjust = cur.target.getData?.("focusAdjust") as FocusAdjustHook | undefined;
      if (adjust) {
        const step = dir === "right" || dir === "up" ? 1 : -1;
        adjust.step(step);
        return;
      }
      grabbed = false;
    }

    const next = pickNextFocus(cur, scan.candidates, dir);
    if (next) {
      currentTarget = next.target;
    }
  };

  const handleTab = (backwards: boolean): void => {
    activate();
    grabbed = false;
    const scan = scanScene(findForegroundScene());
    const cur = currentTarget
      ? scan.candidates.find((c) => c.target === currentTarget) ?? null
      : null;
    const next = pickTabFocus(cur, scan.candidates, backwards);
    currentTarget = next?.target ?? null;
  };

  const handleConfirmDown = (): void => {
    activate();
    const scan = scanScene(findForegroundScene());
    const cur = ensureFocus(scan);
    if (!cur || !scan.scene) return;

    const adjust = cur.target.getData?.("focusAdjust") as FocusAdjustHook | undefined;
    if (adjust) {
      grabbed = !grabbed;
      return;
    }

    if (cur.target.getData?.("focusKind") === "xy-pad") {
      const xyPad = cur.target.getData?.("focusXyPad") as FocusXyPadHook | undefined;
      if (xyPad) {
        pressedTarget = cur.target;
        xyHeldByConfirm = true;
        xyPad.nudgePadCursor(0, 0, true);
        return;
      }
    }

    releasePressedTarget();
    const ptr = makeSyntheticPointer(scan.scene, cur.rect, true);
    pressedTarget = cur.target;
    pressedPointer = ptr;
    cur.target.emit("pointerdown", ptr);
  };

  const handleConfirmUp = (): void => {
    releasePressedTarget();
  };

  const handleBack = (): void => {
    if (grabbed) {
      grabbed = false;
      return;
    }
    const scan = scanScene(findForegroundScene());
    if (scan.topBackdrop) {
      const closeFn = scan.topBackdrop.getData?.("focusBack") as (() => void) | undefined;
      closeFn?.();
    }
  };

  const handleStep = (delta: -1 | 1): void => {
    const scan = scanScene(findForegroundScene());
    if (grabbed && currentTarget) {
      const adjust = currentTarget.getData?.("focusAdjust") as FocusAdjustHook | undefined;
      if (adjust) {
        adjust.step(delta);
        return;
      }
    }
    if (currentTarget) {
      const reorder = currentTarget.getData?.("focusReorder") as ((d: -1 | 1) => void) | undefined;
      if (reorder) {
        reorder(delta);
        return;
      }
    }
    if (scan.magicPad) {
      scan.magicPad.stepWave(delta);
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (destroyed) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isDomModalBlocking(event.target)) return;

    const key = event.key;
    switch (key) {
      case "ArrowUp":
      case "w":
      case "W":
        event.preventDefault();
        handleNav("up");
        return;
      case "ArrowDown":
      case "s":
      case "S":
        event.preventDefault();
        handleNav("down");
        return;
      case "ArrowLeft":
      case "a":
      case "A":
        event.preventDefault();
        handleNav("left");
        return;
      case "ArrowRight":
      case "d":
      case "D":
        event.preventDefault();
        handleNav("right");
        return;
      case "Tab":
        event.preventDefault();
        handleTab(event.shiftKey);
        return;
      case "Enter":
      case " ":
        event.preventDefault();
        if (!event.repeat) handleConfirmDown();
        return;
      case "Escape":
      case "Backspace":
        if (!event.repeat) {
          event.preventDefault();
          handleBack();
        }
        return;
      case "p":
      case "P":
        if (!event.repeat) {
          event.preventDefault();
          EventBus.emit("transport-toggle");
        }
        return;
      case "[":
      case "-":
      case "_":
        event.preventDefault();
        handleStep(-1);
        return;
      case "]":
      case "=":
      case "+":
        event.preventDefault();
        handleStep(1);
        return;
      case "1":
      case "2":
      case "3":
      case "4": {
        const scan = scanScene(findForegroundScene());
        if (scan.magicPad && !event.repeat) {
          event.preventDefault();
          scan.magicPad.selectWaveIndex(Number.parseInt(key, 10) - 1);
        }
        return;
      }
      default:
        return;
    }
  };

  const onKeyUp = (event: KeyboardEvent): void => {
    if (destroyed) return;
    if (event.key === "Enter" || event.key === " ") {
      handleConfirmUp();
    }
  };

  const onPointerDown = (): void => {
    deactivate();
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType === "touch") return;
    if (lastMouseX === null || lastMouseY === null) {
      lastMouseX = event.clientX;
      lastMouseY = event.clientY;
      return;
    }
    const dist = Math.hypot(event.clientX - lastMouseX, event.clientY - lastMouseY);
    lastMouseX = event.clientX;
    lastMouseY = event.clientY;
    if (active && dist > MOUSE_WAKE_PX) {
      deactivate();
    }
  };

  const onSceneReady = (): void => {
    releasePressedTarget();
    grabbed = false;
    currentTarget = null;
    lastRingSig = "";
  };

  const tick = (nowMs: number): void => {
    if (destroyed) return;
    const dtSec = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
    lastFrameMs = nowMs;

    const pads = typeof navigator.getGamepads === "function" ? navigator.getGamepads() : null;
    const res = poller.poll(pads, nowMs);
    const blocking = isDomModalBlocking(document.activeElement);

    if (!blocking && document.visibilityState !== "hidden") {
      for (const act of res.actions) {
        switch (act.type) {
          case "nav":
            handleNav(act.dir);
            break;
          case "confirm-down":
            handleConfirmDown();
            break;
          case "confirm-up":
            handleConfirmUp();
            break;
          case "back":
            handleBack();
            break;
          case "undo":
            EventBus.emit("undo-requested");
            break;
          case "redo":
            EventBus.emit("redo-requested");
            break;
          case "prev":
            handleStep(-1);
            break;
          case "next":
            handleStep(1);
            break;
          case "play":
            EventBus.emit("transport-toggle");
            break;
        }
      }

      const scan = scanScene(findForegroundScene());
      if (scan.magicPad) {
        if (res.rightStick.active) {
          const nx = 0.5 + res.rightStick.x * 0.5;
          const ny = 0.5 + res.rightStick.y * 0.5;
          scan.magicPad.setPadCursor(nx, ny, true);
          padDrivenByStick = true;
        } else if (padDrivenByStick && !xyHeldByConfirm) {
          scan.magicPad.setPadCursor(0.5, 0.5, false);
          padDrivenByStick = false;
        } else if (xyHeldByConfirm && res.leftStick.active) {
          scan.magicPad.nudgePadCursor(res.leftStick.x * dtSec * 0.85, res.leftStick.y * dtSec * 0.85, true);
        }
      } else {
        padDrivenByStick = false;
      }

      if (active) {
        const cur = ensureFocus(scan);
        renderRing(scan.scene, cur?.rect ?? null);
      } else {
        renderRing(scan.scene, null);
      }
    } else if (active) {
      renderRing(findForegroundScene(), null);
    }

    rafId = window.requestAnimationFrame(tick);
  };

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("pointermove", onPointerMove, true);
  EventBus.on("current-scene-ready", onSceneReady);
  rafId = window.requestAnimationFrame(tick);

  return {
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointermove", onPointerMove, true);
      EventBus.off("current-scene-ready", onSceneReady);
      deactivate();
    },
    getState(): FocusState {
      const scan = scanScene(findForegroundScene());
      const matched = active && currentTarget
        ? scan.candidates.find((c) => c.target === currentTarget) ?? null
        : null;
      return {
        active,
        grabbed,
        sceneKey: scan.scene?.scene.key ?? null,
        targetName: matched ? describeTarget(matched.target) : null,
        rect: matched ? matched.rect : null,
        candidateCount: scan.candidates.length,
        trappedByBackdrop: scan.topBackdrop !== null,
      };
    },
  };
}
