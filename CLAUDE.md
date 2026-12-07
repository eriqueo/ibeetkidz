# CLAUDE.md — ibeetkidz

Guidance for Claude when working in this repo.

## What this is

Kidpix-for-audio: a kid-friendly, touch-first, offline-capable browser sound
toy. Record your voice → make it crazy → layer loops → see the sound. Built as a
**fresh** project using kidpix's architecture as reference (NOT a fork of kidpix
code). Tone.js does the audio; the core stays vendor-free behind ports.

## Stack

TypeScript + Vite 6 + React 19 (presentation layer only — the core stays
framework-free). Tone.js ^15. Vitest + Playwright. npm (the committed
`package-lock.json` is authoritative). Node 24. GitHub Pages auto-deploy.

## Architecture rules (hold these)

- **Everything is a `Clip`.** Don't add parallel sound representations.
- **Mutations only via `Command` + `reduce`.** Reducers are pure (no DOM, no
  audio, no Date.now inside) so undo/redo, save, and tests stay free. Randomness
  goes through `RngPort`, never `Math.random` in core.
- **Tiled-backed scenes are data-driven** (`src/assets/maps/*.json`). Static
  chrome in Map, Workshop, Yard, and the optional oval Track is authored in
  Tiled and interpreted generically by `TiledParser` → `TiledSceneAdapter` /
  `ui-scene.ts`. Adding chrome there is a map edit plus an `EventBus` action,
  not a plumbing edit. `TrackV3Scene` is the deliberate half-exception: the
  default side-scroller builds its moving world programmatically, and its
  chrome's PLACES come from `track-v3.json` (so `?edit` can drag them) while
  the WIRING stays in the scene, by object name (`track-chrome-layout.ts`),
  because a RIDE key with a STOP face, a slider and latching picture switches
  have no generic `ui-scene` form.
- **Audio is gesture-gated.** Nothing touches the AudioContext before the boot
  button. The former Track visualizer was removed; analyser access remains an
  audio-adapter diagnostic detail, not a presentation contract.
- **Kid-safe + private.** No network, no accounts, no sharing by default.
- **Forgiving UX.** Undo everywhere; mic-denied must leave the app fully usable.

### Editing without code: `?edit` and `?tune`

Two dev-only surfaces exist so that layout and feel changes are a file edit
Eric makes himself, not an agent round-trip. Both need the dev server started
with writing enabled, `IBK_EDIT=1 npx vite --port 5180 --strictPort --host 0.0.0.0`
(that is how the hwc-home preview runs), and both save over Vite's HMR
channel through `vite-plugins/ibk-map-writer.ts`. Neither can reach a build:
`scripts/check-no-editor-in-dist.sh` fails it if they do.

| URL | Edits | How |
|---|---|---|
| `/?edit` | Tiled chrome in Map, Workshop, Yard, the oval Track, and the side-scroller's decks (`src/assets/maps/*.json`; the side-scroller's is `track-v3.json`, positions only) | drag a box, arrows nudge (shift = 10), Tab cycles, ctrl+S saves |
| `/?tune` | `src/game/game-config.json`: the side-scroller's numbers, the Workshop's rack / grid / tool-modal box, the Yard's siding and assembly-line numbers, and one SHEET per Workshop station (lane name, and the voice of a melody station) | sliders apply live by re-mounting the scene; sheets apply to the next lane without a re-mount; ctrl+S saves, reset returns to the file |

Both surfaces carry the **dev rail** on the left edge (`src/editor/dev-rail.ts`):
one button per screen (it dispatches `setActiveView` directly, skipping the
kid-facing "build a train first" guards), on `?edit` a **drag / play** switch
(also the backquote key; play hides the outlines so the scene's own buttons
work), and a **note box**.

**Preview notes are Eric's inbox for you.** A note saved from the rail is
appended to `design/PREVIEW_NOTES.md` as an open `- [ ]` entry tagged with the
screen and the selected outline. At the start of ibeetkidz work, read the open
entries, do or answer them, and tick them (`- [x]`, plus a few words on what was
done) in the same change. Nothing pushes a note into a running agent session;
this file is the hand-off.

The dev server gzips its responses (`vite-plugins/dev-compression.ts`, serve
only): the tailnet preview used to push 10.6 MB per load up the home line.

Both surfaces also carry the **state dump** for bug reports: the `dump state`
button on `?tune` or the rail, or ctrl+shift+D on either, downloads (and copies) a JSON of
the project, the live config, the running scene's diagnostic getters, the audio
diagnostics and the last window errors (`src/editor/state-dump.ts`). Attach
that file to a bug instead of describing the screen.

Numbers measured off the art (wheel arches,
nameplate, tunnel insets) stay as constants in the scene; they describe PNGs,
not choices. Live apply goes through `SceneSwitch.reload()`, the same
stop → remove → add path a navigation takes, never `scene.restart()`
(scene-switch.ts rule 3).

### Deploying

GitHub Pages is the canonical release target. Cloudflare Pages is a separately
authorized manual fallback; do not run it merely because a build passed.

| Target | How | URL |
|---|---|---|
| **GitHub Pages** | `git push origin main` → Actions | <https://eriqueo.github.io/ibeetkidz/> |
| **Cloudflare Pages** | `npm run deploy` after explicit approval | <https://ibeetkidz.pages.dev> |

**Deploy `dist/`, never `dist-gh/`, to Cloudflare.** `dist-gh/` hardcodes
`/ibeetkidz/` into every asset URL for GitHub's sub-path; on a domain root that
404s every file. `npm run build` emits both — the `deploy:cf` script names the
right one, so use it rather than reconstructing the command.

**A push is not a deploy.** Confirm the live bundle hash matches the one you
built (`rg -o 'assets/index-[A-Za-z0-9_-]+\.js' dist/index.html`, then fetch the
live `/`) before reporting anything as shipped. The Cloudflare production alias
lags the deploy URL by roughly 30–60 s.

Read `BASELINE.md` for dated measurements. Run the gate for current counts.

### Which Track a spec is testing — read this before retargeting one

The Track has two scenes. **`TrackV3Scene` (the side-scroller) is the default
since 2026-08-16; `?oval` opts back into `TrackScene` (the ring).** These specs
pin `?oval` DELIBERATELY, and each says why in its own header — do not "fix"
them by pointing them at the default:

| Spec | Why it needs the ring |
|---|---|
| `track-timing.spec.ts` | Asserts lap geometry. The side-scroller has no lap. |
| `terrain.spec.ts` | Asserts the MOMENTARY terrain path; the side-scroller routes `terrain-picked` into the LATCHING mode system, a different engine call. |
| `chrome-reachable.spec.ts` | Walks the Tiled spawn pipeline. The side-scroller reads chrome positions from its own map and wires controls by name. |
| `built-artifact.spec.ts` | Needs the only scene that runs BOTH loader shapes; the side-scroller never calls `loadSpriteAssets`, so driving the default would quietly narrow the coverage while still passing. |

### Interpreting browser results

State whether browser results came from CI or local hardware. Rerun a failed
hardware-audio spec alone before attributing a capture failure to the change.

## Commit workflow

Conventional commits, intermediate commits after each logical step (same
discipline as the kidpix repo). Feature branches off `main`; PR; green CI
(typecheck + lint + unit + e2e) before merge. Ticket S1 made the Pages **deploy**
job `needs:` the e2e job, so a red e2e now blocks the deploy instead of only
annotating it.

## Current state and history

Moved to **`design/HISTORY.md`** — the four Phaser views and their invariants,
the single-`Phaser.Game` architecture, the `train: TrainCar[]` data model, and
the pre-v2 "looper-stage" history that explains why the core is shaped as it is.
Read it before touching scene lifecycle, the Workshop tool panels, or the audio
engine. `design/PERF_SINGLE_PHASER_GAME.md` has the measurements.

## Gates and follow-ups

Looped clips schedule through `resolveClip` (async, baked + cached), so effected voice lanes loop with
their effects — and a `scheduleGen` guard discards stale async (re)schedules.
Ticket S3 fixed `resolveClip`'s cache key: it now takes `bpm` as an explicit
argument, captured from the adapter's own `tempoBpm` (written only by `setTempo`)
at call time, instead of reading `Tone.getTransport().bpm` back after the bake
`await`. Reading it back could key a wrong-length baked buffer under a stale bpm.
S3's bigger sibling (2026-08-12): `Tone.Offline` SWAPS the global context while a
bake renders, so any live-path `Tone.getTransport()`/bare constructor during that
window bound to a throwaway offline context (a silently dead car; two overlapping
bakes could strand the app deaf). The adapter now pins the booted context
(`liveTransport`/`liveDestination`/`liveCtx`, architecture guard rule 9) and
bakes run single-file, deduped by bake key (`bakeQueue`/`pendingBakes`).

Known follow-ups: `robot` is a comb-delay approximation (not vocoded);
`scheduleStep` only resolves un-effected source buffers synchronously (beat-grid
clips are effect-free, so this is fine in practice).
