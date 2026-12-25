// Runs every press on the page past `StrayTapFilter` before Phaser hears it.
import type Phaser from "phaser";
import { StrayTapFilter, type ControlAt } from "./stray-tap.ts";

/** Any HTML button over the canvas, such as the boot button. */
const HTML_CONTROL: ControlAt = () => ({ target: document, name: "html" });

export function attachStrayTapGuard(game: Phaser.Game): () => void {
  const filter = new StrayTapFilter();

  const controlAt: ControlAt = (clientX, clientY) => {
    const scene = game.scene.getScenes(true).at(-1);
    if (!scene) return null;
    const probe = {
      x: game.scale.transformX(clientX + window.scrollX),
      y: game.scale.transformY(clientY + window.scrollY),
    } as Phaser.Input.Pointer;
    const [top] = scene.input.sortGameObjects(scene.input.hitTestPointer(probe), probe);
    if (!top) return null;
    const name: unknown = top.name || top.getData("focusName");
    return { target: top, name: typeof name === "string" && name ? `${scene.scene.key}/${name}` : "" };
  };

  const onPress = (event: TouchEvent | MouseEvent): void => {
    const onCanvas = event.target === game.canvas;
    const points = "changedTouches" in event ? [...event.changedTouches] : [event];
    const stray = points.map((point) => filter.isStray(
      { time: event.timeStamp, x: point.clientX, y: point.clientY },
      onCanvas ? controlAt : HTML_CONTROL,
    ));
    if (!onCanvas || !stray.every(Boolean)) return;
    event.stopImmediatePropagation();
    // Without this the browser follows an unheard touch with a mouse press.
    event.preventDefault();
  };

  const options = { capture: true, passive: false } as const;
  window.addEventListener("touchstart", onPress, options);
  window.addEventListener("mousedown", onPress, options);
  return () => {
    window.removeEventListener("touchstart", onPress, options);
    window.removeEventListener("mousedown", onPress, options);
  };
}
