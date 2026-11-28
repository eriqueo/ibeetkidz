// The one, permanent Phaser host.
//
// It is rendered by `Shell` ABOVE the view swap, so the element — and with it
// the game, its WebGL context and its single TextureManager — outlives every
// navigation. The views no longer own a canvas; they render only the HTML that
// sits on top of this one (see `PhaserScene`).
//
// Layering: this div is `.shell-root`'s first child, so every view paints above
// it. It is also the only thing here that takes pointer events — all four
// spaces put their whole UI inside Phaser, and the surviving React overlays are
// `pointer-events: none` toasts. Views must therefore keep their own wrapper
// transparent and non-interactive, or they mask the canvas underneath.
import { useLayoutEffect, useRef, useState, type FC } from "react";
import type Phaser from "phaser";
import { EventBus } from "../game/EventBus.ts";
import { ensureGame, refreshScale } from "../game/game-host.ts";

export const GameCanvas: FC = () => {
  const hostRef = useRef<HTMLDivElement>(null);
  const [painted, setPainted] = useState(false);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let pending: Phaser.Scene | undefined;
    const firstFrame = () => {
      pending = undefined;
      setPainted(true);
      EventBus.off("current-scene-ready", onReady);
    };
    const onReady = (scene: Phaser.Scene) => {
      pending?.events.off("render", firstFrame);
      pending = scene;
      scene.events.once("render", firstFrame);
    };
    EventBus.on("current-scene-ready", onReady);
    // useLayoutEffect, not useEffect: the ScaleManager measures this element at
    // boot and a 0x0 measurement makes Scale.FIT oscillate forever. By layout
    // time it is in the document with its real size.
    ensureGame(host);
    // Observe the actual host after layout (including mobile chrome changes).
    // Window resize/pointer events can arrive before its new bounds settle.
    const resizeObserver = new ResizeObserver(refreshScale);
    resizeObserver.observe(host);
    // Keep pointer re-measurement for position-only changes too: ResizeObserver
    // reports size changes, but cached canvas offsets can also become stale.
    //
    // No cleanup teardown of the game itself: it is page-scoped by design.
    host.addEventListener("pointerenter", refreshScale);
    host.addEventListener("pointerdown", refreshScale, true); // touch: no hover
    return () => {
      EventBus.off("current-scene-ready", onReady);
      pending?.events.off("render", firstFrame);
      resizeObserver.disconnect();
      host.removeEventListener("pointerenter", refreshScale);
      host.removeEventListener("pointerdown", refreshScale, true);
    };
  }, []);

  return (
    <>
      <div
        ref={hostRef}
        data-testid="game-canvas"
        style={{
          position: "absolute",
          inset: 0,
          background: "#000",
          pointerEvents: "auto",
        }}
      />
      {!painted && <div className="game-opening" role="status">Opening your game…</div>}
    </>
  );
};
