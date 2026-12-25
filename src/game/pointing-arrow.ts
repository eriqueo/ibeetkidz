// "Tap here first." When a tap cannot do anything yet, an arrow bounces at the control
// that comes first, for the child who cannot read the notice that says the same.
import Phaser from "phaser";
import { EventBus } from "./EventBus.ts";

const NAME = "pointing-arrow";
const FACE = 0xffd166;
const EDGE = 0x2b2440;
/** Above every scene's chrome, panels and chips. */
const DEPTH = 110;
const GAP = 24;
const BOUNCE = { by: 44, ms: 260, times: 5 } as const;
/** Pointing down, tip at the origin. */
const SHAPE = [[0, 0], [-80, -84], [-34, -84], [-34, -170], [34, -170], [34, -84], [80, -84]] as const;
const HEIGHT = 170;

type Control = Phaser.GameObjects.Image | Phaser.GameObjects.Rectangle | Phaser.GameObjects.Container;

function findControl(scene: Phaser.Scene, name: string): Control | undefined {
  return scene.children.list.find((o): o is Control =>
    !!o.input && (o.name === name || o.getData("focusName") === name));
}

function pointAt(scene: Phaser.Scene, name: string): void {
  const control = findControl(scene, name);
  if (!control) return;
  scene.children.getByName(NAME)?.destroy();
  const hit = control.input?.hitArea as Phaser.Geom.Rectangle;
  const at = control.getWorldTransformMatrix();
  const x = hit.x + hit.width / 2 - control.displayOriginX;
  const top = hit.y - control.displayOriginY;
  const above = at.transformPoint(x, top);
  const below = at.transformPoint(x, top + hit.height);
  // Controls along the top edge have no room above them.
  const fromAbove = above.y > HEIGHT + GAP + BOUNCE.by;
  const y = fromAbove ? above.y - GAP : below.y + GAP;
  const arrow = scene.add.graphics()
    .setName(NAME)
    .setDepth(DEPTH)
    .setPosition(above.x, y)
    .setAngle(fromAbove ? 0 : 180);
  const outline = SHAPE.map(([px, py]) => new Phaser.Math.Vector2(px, py));
  arrow.fillStyle(FACE).fillPoints(outline, true).lineStyle(12, EDGE).strokePoints(outline, true, true);
  scene.tweens.add({
    targets: arrow,
    y: y + (fromAbove ? -BOUNCE.by : BOUNCE.by),
    duration: BOUNCE.ms,
    yoyo: true,
    repeat: BOUNCE.times - 1,
    onComplete: () => arrow.destroy(),
  });
  scene.input.once("pointerdown", () => arrow.destroy());
}

/** Answer `point-at` in whichever scene is running. */
export function attachPointingArrow(game: Phaser.Game): () => void {
  const onPoint = (name: string): void => {
    const scene = game.scene.getScenes(true).at(-1);
    if (scene) pointAt(scene, name);
  };
  EventBus.on("point-at", onPoint);
  return () => void EventBus.off("point-at", onPoint);
}
