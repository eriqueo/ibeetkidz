// One `Phaser.Game` for the life of the page.
//
// Why: a `Phaser.Game` owns exactly one `TextureManager`, so the v2 shape — a
// game per mounted view, destroyed on unmount — shared nothing. Every move
// between spaces threw away the WebGL context and re-decoded and re-uploaded
// every texture. Three of the four spaces share the chrome atlas, so that
// decode/upload cost was paid again on each navigation.
//
// This module owns the game and the host element; `SceneSwitch` owns the policy
// for which scene runs (and the ordering rules, which are the subtle part).
// React drives it through `<GameCanvas>` + `<PhaserScene>` and nothing else.
//
// The trade this makes: peak VRAM is now the UNION of the scenes visited rather
// than the largest single scene, because nothing is ever evicted. That is the
// intended trade — the textures are the thing we are keeping.

import Phaser from "phaser";
import { attachFocusNavigator, type FocusController, type FocusState } from "./input/focus-navigator.ts";
import { startGame } from "./main.ts";
import { attachPointingArrow } from "./pointing-arrow.ts";
import { attachStrayTapGuard } from "./stray-tap-guard.ts";
import { SceneSwitch, type SceneClass, type SceneSwapper } from "./scene-switch.ts";

let game: Phaser.Game | null = null;
let host: HTMLElement | null = null;
let hub: SceneSwitch | null = null;
let focus: FocusController | null = null;
let detach: (() => void)[] = [];

/**
 * Boot the shared game into `parent`, once. Idempotent: later calls with the
 * same element are a no-op, which is what React StrictMode's double-invoked
 * effects need.
 *
 * `parent` MUST already be in the document. The ScaleManager measures it at
 * boot; a detached node measures 0x0, after which `Scale.FIT` never settles and
 * the whole page oscillates every frame. The symptom is remote from the cause —
 * Playwright reports "element is not stable" on unrelated React buttons.
 */
export function ensureGame(parent: HTMLElement): Phaser.Game {
  if (game && host === parent) return game;
  if (game) throw new Error("game-host: the shared game already has a different parent");
  host = parent;
  game = startGame(parent);
  const created = game;
  const swapper: SceneSwapper = {
    has: (key) => !!created.scene.getScene(key),
    // SHUTDOWN first — that is the event every scene here hangs its EventBus
    // cleanup on, and `remove` does not fire it. See scene-switch.ts rule 2.
    stop: (key) => void created.scene.stop(key),
    remove: (key) => void created.scene.remove(key),
    add: (scene) => void created.scene.add(scene.KEY, scene, true),
  };
  hub = new SceneSwitch(swapper);
  const ready = hub;
  focus = attachFocusNavigator(created);
  detach = [attachStrayTapGuard(created), attachPointingArrow(created)];
  // Phaser boots asynchronously; until READY the SceneManager only queues.
  created.events.once(Phaser.Core.Events.READY, () => ready.markReady());
  return game;
}

export function getFocusState(): FocusState {
  return focus?.getState() ?? {
    active: false,
    grabbed: false,
    sceneKey: null,
    targetName: null,
    rect: null,
    candidateCount: 0,
    trappedByBackdrop: false,
  };
}

/** Make `scene` the one running in the shared game. Safe before boot. */
export function showScene(scene: SceneClass): void {
  if (!hub) throw new Error("game-host: showScene before ensureGame");
  hub.show(scene);
}

/** Re-mount the running scene as a fresh instance. Dev-only in practice (the
 *  `?tune` panel is the only caller); see `SceneSwitch.reload`. */
export function reloadScene(): void {
  hub?.reload();
}

/** Re-measure the canvas against its parent. See `GameCanvas` for the why. */
export function refreshScale(): void {
  if (!game?.isBooted) return;
  // FIT reads parentSize before refresh() re-measures it. Measure first so a
  // resize cannot leave the canvas fitted to the previous parent dimensions.
  game.scale.getParentBounds();
  game.scale.refresh();
}

/** Test/teardown hatch. Nothing in the app calls this — the game is meant to
 *  outlive every view — but leaving no way back makes the module untestable. */
export function destroyGame(): void {
  focus?.destroy();
  detach.forEach((off) => off());
  detach = [];
  focus = null;
  game?.destroy(true);
  game = null;
  host = null;
  hub = null;
}
