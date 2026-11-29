// Shared press feedback for SELF-DRAWN interactive objects (icon labels, the
// car-type sprites, tool-panel buttons): on pointerdown dip to 92% scale and
// nudge down 2px (a physical "press"), restore on release. The rest state is
// captured at press time so this composes with selection scaling and relayout.
//
// NOTE: this is for objects that draw their own pixels. TRANSPARENT hit-areas
// over painted art (WorkshopScene.makeButton) have nothing to scale, so they use
// a brief fill-flash for feedback instead.
import type Phaser from "phaser";

type PressTarget = Phaser.GameObjects.GameObject & Phaser.GameObjects.Components.Transform;

const FALLBACK_POINTER = {} as Phaser.Input.Pointer;

/**
 * Arm on `pointerdown`, cancel on `pointerout` or `wasCanceled`, and fire `onPress`
 * only when the same pointer releases inside `hit`. Phaser-runtime-free so pure
 * adapters like `TiledSceneAdapter` stay headless-testable.
 */
export function bindRelease(
  hit: Phaser.Events.EventEmitter,
  onPress: () => void,
  feedback?: (pressed: boolean) => void,
): () => void {
  let owner: Phaser.Input.Pointer | null = null;
  const cancel = () => {
    owner = null;
    feedback?.(false);
  };
  hit.on("pointerdown", (pointer: Phaser.Input.Pointer = FALLBACK_POINTER) => {
    if (owner) return;
    owner = pointer;
    feedback?.(true);
  });
  hit.on("pointerout", (pointer: Phaser.Input.Pointer = FALLBACK_POINTER) => {
    if (pointer === owner) cancel();
  });
  hit.on("pointerup", (pointer: Phaser.Input.Pointer = FALLBACK_POINTER) => {
    if (pointer !== owner) return;
    cancel();
    if (!pointer.wasCanceled) onPress();
  });
  return cancel;
}

export function pressPop(obj: PressTarget): void {
  let baseY = 0;
  let baseScale = 1;
  obj.on("pointerdown", () => {
    baseY = obj.y;
    baseScale = obj.scaleX;
    obj.setScale(baseScale * 0.92);
    obj.setY(baseY + 2);
  });
  const restore = (): void => {
    obj.setScale(baseScale);
    obj.setY(baseY);
  };
  obj.on("pointerup", restore);
  obj.on("pointerout", restore);
}
