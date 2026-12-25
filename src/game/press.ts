// Shared press feedback for SELF-DRAWN interactive objects (icon labels, the
// car-type sprites, tool-panel buttons): on pointerdown dip to 92% scale and
// nudge down 2px (a physical "press"), restore on release. The rest state is
// captured at press time so this composes with selection scaling and relayout.
//
// NOTE: this is for objects that draw their own pixels. TRANSPARENT hit-areas
// over painted art (WorkshopScene.makeButton) have nothing to scale, so they use
// a brief fill-flash for feedback instead.
import type Phaser from "phaser";

const FALLBACK_POINTER = {} as Phaser.Input.Pointer;

/**
 * Arm on `pointerdown`, cancel on `pointerout` or `wasCanceled`, and fire `onPress`
 * only when the same pointer releases inside `hit`. A second finger waits for the first;
 * a press whose release never arrived gives way. Phaser-runtime-free so pure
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
    if (owner && owner !== pointer && owner.isDown) return;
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

/** Report one pointer's press and release on `hit`. A second finger is ignored until the
 *  first lifts; one whose release never arrived gives way to the next press. */
export function bindHold(hit: Phaser.Events.EventEmitter, onHold: (down: boolean) => void): void {
  let owner: Phaser.Input.Pointer | null = null;
  hit.on("pointerdown", (pointer: Phaser.Input.Pointer = FALLBACK_POINTER) => {
    if (owner && owner !== pointer && owner.isDown) return;
    owner = pointer;
    onHold(true);
  });
  const release = (pointer: Phaser.Input.Pointer = FALLBACK_POINTER) => {
    if (pointer !== owner) return;
    owner = null;
    onHold(false);
  };
  hit.on("pointerup", release);
  hit.on("pointerout", release);
}
