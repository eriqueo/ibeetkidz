// What a rider plays when a child taps them on the Track: the same instrument they
// play in the song, walking up and down the song's own scale so it always fits.
import { resolveInstrument, type InstrumentId } from "../core/instruments.ts";
import { liveTrain } from "../core/project-state.ts";
import { degreeToNote } from "../core/scale.ts";
import type { Clip, Project } from "../core/types.ts";
import { riderSprite } from "./instrument-station.ts";
import { laneGroup } from "../core/lane-color.ts";

export type JamSound =
  | { readonly kind: "clip"; readonly clip: Clip; readonly volume: number }
  | { readonly kind: "note"; readonly note: string; readonly instrument: InstrumentId; readonly volume: number };

/** Up, down and home again: repeated taps make a tune instead of one repeated note. */
const TUNE = [0, 2, 4, 5, 4, 6, 5, 2] as const;
/** A lane turned right down in the mix still answers a tap. */
const QUIETEST = 0.5;

/** `tap` counts this rider's taps, from 0. Null if the rider has left the train. */
export function jamSound(
  project: Project,
  instanceId: string,
  riderKey: string,
  tap: number,
): JamSound | null {
  const partId = liveTrain(project).find((c) => c.instanceId === instanceId)?.partId;
  const layers = (project.parts.find((p) => p.id === partId)?.layers ?? []).filter(
    (l) => riderSprite(l.station, l.kind, laneGroup(l.kind, project.clips[l.clipId])) === riderKey,
  );
  // One rider can play several lanes (the frog has every drum), so taps take turns.
  const layer = layers[tap % Math.max(1, layers.length)];
  if (!layer) return null;
  const volume = Math.max(QUIETEST, layer.volume);
  if (layer.kind === "drum") {
    const clip = project.clips[layer.clipId];
    return clip ? { kind: "clip", clip, volume } : null;
  }
  const row = TUNE[Math.floor(tap / layers.length) % TUNE.length]!;
  return {
    kind: "note",
    note: degreeToNote(project.scaleId, project.keyId, row),
    instrument: resolveInstrument(layer.instrument, layer.wave),
    volume,
  };
}
