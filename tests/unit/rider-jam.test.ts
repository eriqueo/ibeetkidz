import { describe, expect, it } from "vitest";
import { starterBeat } from "../../src/core/generative.ts";
import { activeLayers, emptyProject, liveTrain, reduce } from "../../src/core/project-state.ts";
import { degreeToNote } from "../../src/core/scale.ts";
import type { Clip, Layer, Project } from "../../src/core/types.ts";
import { jamSound } from "../../src/game/rider-jam.ts";

const voice: Clip = {
  id: "clip-voice",
  source: { kind: "recording", bufferId: "buf-1" },
  effects: [],
  color: "#fff",
  label: "My Voice",
};

const lane = (over: Partial<Layer>): Layer => ({
  ...activeLayers(starterBeat().reduce(reduce, emptyProject("p")))[0]!,
  ...over,
});

/** One car with the starter drums, a guitar turned right down, and the child's own voice. */
function song(): Project {
  let p = starterBeat().reduce(reduce, emptyProject("p"));
  p = reduce(p, { type: "addClip", clip: voice });
  p = reduce(p, { type: "addLayer", layer: lane({ id: "mine", clipId: voice.id, station: "mic" }) });
  p = reduce(p, {
    type: "addLayer",
    layer: lane({ id: "gtr", kind: "melody", steps: [], notes: [], station: "guitar", instrument: "pluck", volume: 0.05 }),
  });
  return p;
}

describe("tapping a rider on the Track", () => {
  const p = song();
  const car = liveTrain(p)[0]!.instanceId;

  it("walks the drummer through every drum in the car", () => {
    const heard = [0, 1, 2, 3].map((tap) => {
      const jam = jamSound(p, car, "inst-drums", tap);
      return jam?.kind === "clip" ? jam.clip.id : null;
    });
    expect(new Set(heard.slice(0, 3)).size).toBe(3);
    expect(heard).not.toContain(null);
    expect(heard).not.toContain(voice.id);
    expect(heard[3]).toBe(heard[0]);
  });

  it("plays the child's own recording on the singer", () => {
    expect(jamSound(p, car, "inst-mic", 0)).toMatchObject({ kind: "clip", clip: { id: voice.id } });
  });

  it("makes a tune in the song's scale, loud enough to hear", () => {
    const inScale = Array.from({ length: 7 }, (_, row) => degreeToNote(p.scaleId, p.keyId, row));
    const notes = [0, 1, 2, 3].map((tap) => jamSound(p, car, "inst-guitar", tap)!);
    for (const jam of notes) {
      expect(jam).toMatchObject({ kind: "note", instrument: "pluck", volume: 0.5 });
      expect(inScale).toContain(jam.kind === "note" && jam.note);
    }
    expect(new Set(notes.map((n) => n.kind === "note" && n.note)).size).toBeGreaterThan(2);
  });

  it("stays quiet for a rider or a car that has gone", () => {
    expect(jamSound(p, car, "inst-violin", 0)).toBeNull();
    expect(jamSound(p, "gone", "inst-drums", 0)).toBeNull();
  });
});
