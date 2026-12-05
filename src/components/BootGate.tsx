// Gesture gate: Web Audio can't start without a user gesture. Tapping START
// resumes the AudioContext, loads builtins, restores the last jam, and sets the
// default on-beat snap — then reveals the app.
//
// Boot is allowed to FAIL. Before this, a rejected `engine.start()` left `busy`
// stuck true and the button dead under "TAP TO START" forever — the one screen
// a kid can't get past. Now every audio failure lands in a legible retry state.
// Storage failures are deliberately NOT fatal: a full or private-mode device
// should still get to play, it just can't keep the song (the notice for that
// lives on `AppProvider`, since autosave can break at any moment).

import { useCallback, useEffect, useRef, useState, type FC } from "react";
import {
  useApp,
  loadLast,
  probeBlobStore,
  probeEnvironment,
  reportStorageTrouble,
} from "../app/context.tsx";
import { anyGamepadButtonPressed } from "../game/input/gamepad-poller.ts";

type Phase = "idle" | "busy" | "failed";

export const BootGate: FC<{ onStarted: () => void }> = ({ onStarted }) => {
  const { engine } = useApp();
  const [phase, setPhase] = useState<Phase>("idle");
  const phaseRef = useRef<Phase>("idle");
  phaseRef.current = phase;
  const btnRef = useRef<HTMLButtonElement | null>(null);

  const start = useCallback(async (): Promise<void> => {
    if (phaseRef.current === "busy") return;
    phaseRef.current = "busy";
    setPhase("busy");
    try {
      const probe = probeEnvironment();
      if (!probe.storage) reportStorageTrouble("blocked");
      if (!probe.audio) throw new Error("no AudioContext in this browser");
      await engine.start(); // resume context + load builtins
      engine.setQuantize("beat"); // everything lands on the beat by default
      void probeBlobStore(); // after audio, so it never delays the START gesture
    } catch {
      phaseRef.current = "failed";
      setPhase("failed");
      return;
    }
    // A save we can't read back must not cost the kid the whole app.
    try {
      await loadLast(); // bring back the last saved jam, if any
    } catch {
      reportStorageTrouble("blocked");
    }
    onStarted();
  }, [engine, onStarted]);

  const startRef = useRef(start);
  startRef.current = start;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      if (document.activeElement === btnRef.current) return;
      event.preventDefault();
      void startRef.current();
    };
    window.addEventListener("keydown", onKeyDown);

    let rafId = 0;
    const pollGamepad = (): void => {
      if (phaseRef.current !== "busy") {
        const pads = typeof navigator.getGamepads === "function" ? navigator.getGamepads() : null;
        if (anyGamepadButtonPressed(pads)) {
          void startRef.current();
          return;
        }
      }
      rafId = window.requestAnimationFrame(pollGamepad);
    };
    rafId = window.requestAnimationFrame(pollGamepad);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div id="boot-gate">
      {phase === "failed" && (
        <div id="boot-oops" role="alert">
          <p className="boot-oops-title">😅 Oops! The sound didn't wake up.</p>
          <p className="boot-oops-body">Let's give it another try!</p>
        </div>
      )}
      <button
        ref={btnRef}
        id="boot-button"
        type="button"
        autoFocus
        disabled={phase === "busy"}
        onClick={() => void start()}
      >
        {phase === "busy" ? "Opening your game…" : phase === "failed" ? "▶ TRY AGAIN" : "▶ TAP TO START"}
      </button>
    </div>
  );
};
