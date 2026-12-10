# iBeetKidz baseline

Measured 2026-09-19 for the art-preserving playback and graphics repair. This file owns
current measurements; earlier release baselines remain in Git history. The
[improvement roadmap](design/IMPROVEMENT_ROADMAP.md) owns next steps.

## NBR first-install transfer experiment

The [completed four-workflow experiment](design/network-bytes/README.md) extends this first PR with per-resource traces, all five optimization stages and the final score.

Baseline commit `3907a53139843dd6e46e41ee1833ae7f12635c1c`. The game stores songs locally and has no accounts. In the absence of traffic weights, Workshop and Track each contribute half the score. Each journey includes one cold and one warm visit. Compare sums of the four cell medians.

| Journey and cache | Baseline bytes | Candidate bytes | HTTP exchanges before → after |
|---|---:|---:|---:|
| Workshop, cold | 55,324,997 | 34,208,646 | 108 → 113 |
| Workshop, warm | 0 | 0 | 0 → 0 |
| Track, cold | 55,324,997 | 34,208,646 | 108 → 113 |
| Track, warm | 0 | 0 | 0 → 0 |
| Sum of medians | **110,649,994** | **68,417,292** | **216 → 226** |

The measured reduction was **38.17%**, below the 50% target. The nine-page atlas transferred 20,455,144 bytes including headers on a representative cold visit, down from 41,571,414 bytes for the original two pages fetched twice. Splitting pages added requests. The original and new atlas files themselves total 20,784,314 and 20,448,450 bytes respectively.

Five alternating baseline/candidate pairs ran on hwc-home with Node 24.22.1, Playwright 1.61.0 and Chromium 156.0.8078.79. Cold Workshop baseline samples were 55,324,997 bytes in pairs 1, 2, 3 and 5. Pair 4 transferred 70,687,723 bytes and included a third request for the large atlas page. Candidate samples in order were 34,208,283 / 34,208,646 / 34,208,646 / 34,208,646 / 34,208,525 bytes. All five cold Track pairs matched their respective medians. Every warm sample was zero. A supplementary check with disk-backed profiles also completed both cold journeys at 55,335,686 and 34,219,335 bytes respectively, followed by zero-byte warm visits.

* **Workshop.** Start a new profile at 1280 × 720, tap Start, enter Workshop from the Map, tap tempo up and read the changed BPM. Close the tab, reopen in the same profile, check the saved tempo and repeat the edit.
* **Track.** In another new profile, tap Start, enter Track from the Map, ride the starter song, confirm the audio transport started, then stop and confirm it stopped. Close the tab and repeat with the installed cache.

The harness serves the real root production build over local HTTP/1.1, with gzip for text and a ten-minute HTTP cache lifetime. It records GET request lines and headers and per-response socket bytes including headers and compressed body. It waits for service-worker installation and a further 1.5 seconds on every visit. The worker's separate fetches count. Browser cache hits transfer zero bytes. There is no TLS or packet overhead in the score. The runner rejects unexpected external requests, WebSockets, HTTP errors and unfinished origin responses. This measures a local release visit on Chromium, with the real game and its read-only tempo and transport probes. It does not measure a deployed CDN, Safari or a real traffic mix.

To repeat, save the baseline and candidate release artifacts outside the checkout. Run `npm ci` and `npx vite build --outDir /absolute/path/to/artifact` at each revision. In the candidate checkout:

```sh
export CHROME=$(command -v chromium)
for pair in 1 2 3 4 5; do
  for side in baseline candidate; do
    node scripts/measure-wire.mjs "/absolute/path/to/$side" "$side-$pair" >> samples.jsonl || exit 1
  done
done
jq -c '[.label,.journey,.visit,.total,(.hits|length)]' samples.jsonl
```

The original Map warm-up and Workbox installation each downloaded the two UI WebP pages. Workbox reloads fixed-name assets with revisions. Content-hashed page names let it reuse HTTP cache entries while the atlas manifest still receives a revision. Hashing alone left the 15.36 MB page duplicated in the measured browser. A five-page trial still duplicated its 9.02 MB page. Packing into nine pages of at most 2752 × 1500 removed the repeat image transfers. No download moved outside the journey.

All 123 named frames matched the baseline in logical dimensions, trim offsets and visible RGBA. Decoded atlas allocation by page area fell from 130,809,240 to 128,138,668 bytes. Both versions retain every offline dependency. The resource table below records the earlier two-page repair.

**Where the remaining bytes go.** One completed cold Track visit transferred 20,455,144 bytes for nine UI page requests, 4,329,372 for the four scene backgrounds, 3,334,575 for Workshop car artwork, 4,609,246 for other images and icons, 729,350 for other sprite sheets and manifests and 750,959 for scripts, HTML and other text. Only 9,293 bytes were repeat URLs. Largest individual candidate responses were the 5,213,354- and 5,169,254-byte UI WebP bodies.

**Why the trials stopped.** Another 6.55 MB per cold visit would be needed for 50%. As an offline size comparison, decoding every candidate PNG/WebP to PNG, encoding with `cjxl -d 0 -e 7` (libjxl 0.11.2), and taking the smaller file for each of 90 images saved 3,572,449 bytes before any decoder cost. A separate trial subtracting idle/passive frames from 43 related states, aligning by registration or resizing the predictor and losslessly encoding the residual, saved 629,810 bytes before reconstruction overhead. Even adding both estimates and eliminating all 750,959 text bytes falls short. Those estimates overlap and are excluded from the measured result. The existing art checks require every visible atlas pixel; smaller drawings and quantized palettes fail that contract. Skipping scene downloads on first install would remove offline access to those scenes.

## Environment and limits

- Local source: this release worktree, based on `e5fcd11`.
- Node: 22.22.2; npm with the committed lockfile.
- Browser: system Chromium on hwc-server, headless WebGL through SwiftShader.
- Image tools: `uv run --with-requirements scripts/requirements-ui-atlas.txt`.
- Local Playwright uses an external config selecting system Chromium. Its server
  working directories and artifact fixture path point to this repository.
- Physical iPad, Eric's exact affected song/browser, and ten-minute thermal
  behavior remain unverified. Software-renderer results are not iPad results.
- This file records local evidence. Deployment is subject to the exact commit's
  GitHub Actions release gate and a live browser check.

## Resource measurements

| Resource | Before repair | Current (Wave 2) |
|---|---:|---:|
| WebGL backing buffer | fixed 2560 × 1440 | display CSS × pixel density, capped at 2560 × 1440 |
| Layout coordinates | 2560 × 1440 | unchanged |
| UI atlas decoded RGBA | 243,236,864 bytes | 130,809,240 bytes (124.75 MiB) |
| UI atlas payload | 3,877,979 bytes | 20,784,314 bytes (2 lossless WebP pages) |
| UI frames / pages | 114 / 4 | 123 / 2 |

Decoded bytes are width × height × four, including atlas padding. They are not
measured total GPU allocation. Framebuffers, drivers and other textures add cost.
All 123 frames retain source resolution and visible post-wash RGBA pixels.
Transparent padding is trimmed without changing logical sprite bounds. The
124.75 MiB decoded footprint is 48.7% below the original; its policy ceiling is
128 MiB (`scripts/ui-atlas-policy.json`). Rich controls and removing lossy
palette quantization increase download size. The largest page is 14.65 MiB; the
offline per-file ceiling is 16 MiB and the build checks that every runtime asset
enters the precache.

The intermediate fixed-720p/half-size-art repair used 75.96 MiB, but Eric rejected
its visual quality. It is not the accepted baseline. The current source-hash gate
pins all 19 rich controls from `c39e14e`; the pixel gate rejects visible color or
resolution loss. Both gates were observed rejecting violations this session.

An isolated full/half/full buffer experiment on the same idle Track measured
mean frame intervals of **96.54 / 25.74 / 101.84 ms**. Canvas and renderer dimensions
both changed; logical dimensions remained fixed. This supports the pixel-budget
change but is not a device-wide frame-rate guarantee. The earlier viewport-only
experiment did not change the backing buffer and is not used as release proof.

Before repair, a visible Intel Arc preview of the earlier live build averaged
16.69 ms for one car and 16.70 ms for three repeated drum cars, with no observed
late audio events in eight-second samples. That fixture did not reproduce the
reported laptop symptom. Do not compare its hardware numbers directly to the
local software renderer.

With the intermediate, reduced artwork loaded, three repeated drum cars on the same software
renderer averaged **27.50 and 27.57 ms** per frame, versus **113.2 and 121.4 ms**
before repair. Resident texture dimensions imply 112.48 MiB of decoded RGBA.
Both five-second samples had audible master output and no counted late audio
events. These short stress samples establish a graphics improvement, not proof
that every song or physical device is smooth.

After restoring rich controls and full-resolution, full-color atlas frames, the
same three-car fixture averaged **27.19 and 26.47 ms** per frame. This used the
same headless SwiftShader renderer, 1280×800 viewport and density 1 (1280×720
drawing buffer). Both five-second samples produced master output, with zero
counted late audio events and no browser errors. Resident texture dimensions
imply 172.07 MiB decoded RGBA. Thus this display retains the earlier speed gain
without the rejected art reduction. Larger/denser displays intentionally render
more pixels; these measurements do not establish their performance.

## Audio resource measurements

Measured 2026-09-19 on the audio resource slice. Fixture: one car of six lanes —
16th-note drums, an effected beat-snapped recording (fake mic), piano triads on
every 16th through an echo chain, bells, a lead with a bend, a roll and a long
note, and a Voice Keys sampler lane. 120 BPM, headless SwiftShader Chromium.
`getAudioDiag()` now reports these counts; read them with `?audiodiag`.

| Ride | Scheduled note events | Melody voices before | Melody voices now |
|---|---:|---:|---:|
| 1 car | 63 | 63 | 60 |
| 3 cars, same car repeated | 189 | 189 | 63 |
| 3 distinct (duplicated) cars | 189 | 189 | 63 |

"Before" is exact by construction: the old scheduler built one instrument per
note event. A voice is now reused only when it is silent for the next note's
whole span — held length plus release tail, doubled for the fastest terrain — so
chords, bends, rolls and tails keep their own voices and nothing is stolen. One
bar of dense piano barely shares (each tail outlasts the bar); the saving is
across bars, so the count follows the densest bar instead of the train length.
Counts held steady through 12 tempo edits, six stop/start cycles and a further
steady ride (they move with tempo, because spans are in seconds: 118 at 145 BPM
with one copy's echo changed). In the same four-second window after pressing
Ride, the three-car fixture fired 149 scheduled events against 60 before: the
old build spent that time constructing instruments.

Not improved: tempo edits while riding still rebuild the whole schedule, and
both builds counted late events there (worst 243 ms now, 101 ms before, on a
software renderer; samples too small to rank). Sample players are still one per
scheduled hit (60 for this fixture). Neither is measured on Eric's laptop or an
iPad.

Disposable derived audio — effect bakes, beat-snapped loops, prepared schedule
buffers, trimmed sampler copies and synthesized drums — now lives in
least-recently-used caches capped at 24 MiB each (`DERIVED_CACHE_BYTES`, a
guideline pending device evidence). Twelve tempos took the loop cache to 12
entries / 4.6 MiB, far under the cap; eviction itself is covered by unit tests,
not by this fixture. Recordings and built-ins are never in these caches.

The same run exposed a wrong-sound bug: `duplicateCar` copies lanes with their
ids, and the adapter shared one effect chain per lane id, so a copy with its
echo/tone/crunch/wobble changed played through the original's chain on a ride.
The chain key now includes those settings (observed: 1 → 2 effect nodes).

## Field evidence: the reported lag (2026-09-20)

`?perf` mounts a recorder (frame pacing, Phaser update/render split, long
tasks, audio scheduler counters; COPY/SAVE, no network). Eric's report from the
affected laptop — Chrome 150, Intel Arc (MTL), 2532×1425 canvas at density 1, a
three-car song with 27 layers and 27 recordings:

- Steady state was healthy: 165 fps, 6.1 ms frames, update 0.2 ms, render
  0.4 ms, zero late audio. **Rendering was not the lag.**
- Every spike was a main-thread long task of 156–238 ms landing on a schedule
  rebuild (Ride, mute/tarp, audible edit), with 4 late audio events behind them
  and the lookahead already ratcheted to 0.2 s. A CPU profile put the time in
  Tone node construction: each rebuild disposed and rebuilt ~90 instruments and
  players. They are now silenced, disconnected and banked (96 voices / 128
  players; past that a cleared one is disposed). Same dense three-car fixture,
  eight reschedules, SwiftShader: **one 58 ms long task, against nine of
  113–168 ms**. Not yet re-measured on Eric's laptop.
- Entering the Track cost one 1.84 s long task: `texImage2D` for the three
  lossless UI atlas pages, once per session at first use (1.07 s locally). It
  cannot be removed without shrinking the art. `MapScene.warmUiAtlas` moves it
  to the Map, in the background; locally the first Track entry dropped from
  1046+239 ms of long tasks to 248 ms. The upload still blocks ~1 s on the Map.
- The same session exposed a stale-install fault: fixed-name files under
  `assets/` were precached with no revision, so installed apps never received a
  repacked atlas and drew fallback rectangles. Fixed and enforced in `check:pwa`.

### Second report (2026-09-21): the lag that frame timing cannot see

Same laptop and song, on the recycling build. The rebuild freezes were gone: a
tarp and its removal cost 24 and 18 ms frames, no long task, zero late audio,
and every other second held 165 fps at 6.1 ms. Eric still saw "super laggy".

The train's position was read straight off `AudioContext.currentTime`, which
does not advance continuously: on Linux Chrome at 48 kHz it holds, then jumps
42.67 ms (2048 frames). Measured in system Chromium: 148 of 240 frames saw no
change at 60 Hz; at 165 Hz that is roughly six frames in seven. The world moved
about 23 times a second however fast it was drawn. `SmoothClock`
(`src/adapters/smooth-clock.ts`) rebuilds the clock as wall time plus a slowly
filtered offset, at the mean of the sawtooth so sync is unchanged, and the
Track draws from `getTransportBars()`. Drawn position per frame on one ride,
before → now: **104 of 299 frames still → 0**, smallest move 0 → 0.85× the
mean. Audio scheduling does not use it. The recorder now reports `stillFrames`
and `motionUneven`, because its first version could not see this at all.
Not yet confirmed on Eric's laptop. Still open from this report: one 1.76 s
long task on the Map (the atlas upload) and 232 ms on the first Ride.

### Third report (2026-09-21): confirmed, and the atlas freeze explained

On the smoothed-clock build the same laptop reported `stillFrames` 0 for every
riding second, zero late audio, 165 fps. Two things were left in it.

- `motionUneven` ran 1.2–3.6 although frames were exactly 6.1 ms apart. The
  clock was fed `performance.now()` at the moment the callback RAN; frames are
  even, callbacks are not. It is now fed the frame's own timestamp. Locally,
  speed per frame-millisecond: within **0.97–1.03×** the mean over 299 frames.
  The recorder's figure is now per frame-millisecond too.
- The 1.8 s freeze still landed on Track entry: Eric left the Map in ~4 s, so
  the warm-up was abandoned and the Track paid in full. The cost was never the
  GPU copy. Chrome decodes an `<img>` lazily, inside `texImage2D`, on the main
  thread. `createImageBitmap` decodes on a worker: upload per page **250 ms →
  36 ms** (SwiftShader), texels identical to the `<img>` path over a
  1,521-point grid with 1,399 semi-transparent samples. First Workshop entry
  straight off the Map: long tasks over 100 ms went from ~1.3 s total to
  **103 + 229 ms**. WebGL only; Canvas and any refusal use Phaser's own path.
  The Map warm-up stays. Not yet re-measured on Eric's laptop.

The first Ride of a session froze 230–290 ms there: the one schedule that has
no banked voices to reuse. `AudioEngine.rehearse` now schedules the ride's plan
against the STOPPED transport, four events per task, when the Track opens, then
clears it — which banks every voice and player. Any play or edit supersedes it.
Dense three-car fixture, CPU time inside Tone in the 600 ms after the Ride
press (sampling profiler, SwiftShader): **416 ms → 42 ms**; no long task over
60 ms while rehearsing. Not yet re-measured on Eric's laptop. The Workshop's
first Play is not rehearsed (one car, a smaller build).

### "Notes cut off early" (2026-09-21): what it is NOT

Eric described the remaining glitch as notes ending prematurely, on a steady
Workshop loop whose report read perfectly healthy (no long task, no late event).
The voice pool and the voice recycler were the obvious suspects and were tested
by ear-equivalent: the dev bridge gained `renderSongWav()` (one ride captured
off the master bus), and the same four-bar ride was rendered and compared as
loudness over time —

- shared voices vs one voice per note, for piano, bells, pluck, organ, smooth
  and brass: envelopes match; the differences are single onsets landing 40–60 ms
  apart between two runs, not shortened notes;
- fresh voices vs recycled ones (after a loop, two live edits and a stop): same;
- a voice-notes lane on one shared `Tone.Sampler` vs one sampler per note, with
  the same pitch struck back to back: RMS per second identical to three places.

So sharing and recycling do not shorten notes in a render. The cause is still
unknown. What no counter could see was the AUDIO THREAD: `getAudioDiag().output`
and the recorder's `dropouts` / `dropoutMs` now read Chrome's
`AudioContext.playbackStats` (through standardized-audio-context's
`_nativeContext` — the wrapper hides it). A report with dropouts above zero
while Eric hears it means the output device is starving; zero means the notes
really are being scheduled short, and the search goes back into the scheduler.
Harnesses: `note-cutoff-ab.mjs`, `note-cutoff-recycle.mjs`,
`note-cutoff-sampler.mjs` in the agent folder.

**The loop wrap (2026-10-05).** `renderSongWav()` is a live capture of ONE pass:
`captureBars` stops a tick before the loop wraps, so the tests above never heard
a second loop — the place Eric hears the fault. `loop-wrap-capture.mjs` taps the
live master bus (no app change) for 5–9 loops of a dense car: drums, a raw and an
echo-baked recording, piano chords through a lane echo, bells, a bend, a roll, two
held organ notes and a voice-notes lane. It compares each loop with the next, and
loop 4 with loop 1 (a cut that repeats every loop would hide from the first test).
One car at 100, 160 (3.2 s recording in a 1.5 s bar) and 180 bpm, and three cars
at 140: no note is shortened. The only differences are single 10 ms windows on
transients where the bar is not a whole number of windows. Workshop loop play is
the same scheduler call as a one-car ride (`cycleBars` 1), so it is covered.

Two facts read from the installed Tone 15 while doing it. A `Tone.Player` started
again while still sounding stops its newest source dead, with no fade; one player
serves one hit, so this happens only when a clip outlasts its own cycle (or inside
a roll), and the clip then restarts — it is not heard as a missing note. And every
source node carries a silent gain wired to the speakers (standardized-audio-context's
`addSilentConnection`); it disconnects on `ended` and is not a leak.

So the scheduler is cleared as far as a machine without speakers can clear it.
What remains is the output path (underruns), which needs the `dropouts` reading
from Eric's laptop during an audible glitch.

### The mix was louder than the speakers (2026-10-05)

Eric sent an export of his song (`my-train-song.wav`, 5.7 s). It holds no gap
and no shortened note, but **1.82% of its samples sit at full scale**, in
flat-topped runs up to 41 samples long, on every loud hit. Each lane and each
recording is levelled on its own; nothing bounded their sum. The dense test car
at lane volume 0.9 reproduces it: peak 1.87× full scale, 1.84% of samples at or
past it. An output device flattens whatever passes 1.0, so the loud hits broke
up. Whether this is everything Eric calls "cut off" is not confirmed; it is a
real fault in the sound he sent.

The fix is a last stage on the master bus (`installMasterLimiter`): the same
soft-knee curve recordings already pass through (`limit`), applied to the sum.
It is untouched below 0.7 and tops out at 0.9, so a normal song loses 0.9 dB and
a loud one is rounded instead of flattened. Same car after: peak 0.9 or under,
0 samples at full scale, still no loop-to-loop difference.

`Tone.Limiter` was tried first and made it worse: peak 2.54×, 2.39% past full
scale. It is a compressor with a 3 ms attack and automatic make-up gain, not a
ceiling. The oversampling filter also rings past a flattened top, which is why
the curve stops at 0.9 and not 0.97 (0.97 left samples at full scale).

`tests/e2e/master-level.spec.ts` pins it: a five-lane car at volume 0.75 had
3,531 samples at full scale without the stage and has none with it.

## Verification

Re-measured 2026-10-10 at the P8 controls batch (`8b0532e`: ring players for
long recordings, My Voice on/off switches, the starter beat, the Yard bar, the
one-row Track header): typecheck and lint passed; `npm test` 734 tests in 50
files, none skipped; the full local browser suite with the nix Chromium on
hwc-home was 76 passed, 1 opt-in skipped, 2 failed, of which `terrain.spec`
("a hill bends the live transport") passed when re-run alone (the documented
load flake) and `track-release-evidence.spec` failed on a stale STOP slot
reference, fixed in the same commit and green on re-run. The 2026-09-19
figures below are the previous measurement.

- `npm run typecheck`: passed.
- `npm test`: 712 tests in 47 files passed; none skipped.
- `npm run lint`: passed.
- `npm run build`: both root and Pages artifacts passed, including notices,
  editor exclusion and PWA precache checks.
- UI atlas regeneration/pixel fidelity and AR-069 source identity/alpha: passed.
- New engine regressions first failed against the old behavior: redundant
  rescheduling, repeated preparation, and undo during preparation. They now pass.
- Display-density assertions first rejected the fixed 720p buffer. The resize
  journey also exposed stale parent bounds after returning from Track. Measuring
  the parent before FIT and observing the host resolved it. Both density 1 and 2
  journeys now pass through all scenes, real landmark clicks, resize and revisit.
- Actual Workshop and three-car Track screenshots inspected at 1920×1080 density
  1 and 1024×768 density 2 (2048×1152 drawing buffer). Rich controls and original
  character/panel detail are present.
- Full local browser suite: 74 passed, one opt-in audio stress check skipped.
  This includes production screenshots, real controls, recording, export,
  offline boot, staged updates and restored-art display-density checks.
- The hosted run exposed a timing assumption in the oval coupling test. It read
  positions two frames after changing bars, while a car could still be hopping.
  Local reproduction failed twice in three runs. The test now waits for the
  actual hop to end, with a deadline; all spacing thresholds remain unchanged.

| Built artifact | Files | Bytes |
|---|---:|---:|
| `dist/` | 110 | 42,353,955 |
| `dist-gh/` | 110 | 42,354,865 |

### 2026-11-28 Re-baseline (Phase 1 `3e16f3c`, Phase 2 `7d8ad6e`, & Wave 1 UI/UX Overhaul)

- **Phase 1 (`3e16f3c`):** Consolidated `28` `ride-*-*.png` per-car rider files into `7` canonical `120×120` `ride-<station>.png` sprites with bounded `crewLayout` occlusion. `dist-gh/`: `102` files, `30,283,145` bytes. Playwright on `hwc-home`: `89 passed, 1 skipped` (opt-in `audio-stress.spec.ts`); GitHub Actions `asset-size` + `build-and-deploy` green (`index.html` sha256 `8f42c938...`, `index-WYze64wN.js` sha256 `b03480ac...`).
- **Phase 2 (`7d8ad6e`, bundled with Wave 1):**
  - Open-car bodies cropped at build time (`vite-plugins/runtime-artwork.ts` + `src/game/alpha-bounds.ts`) with preserved `CANVAS_SIZE` origin: emitted `car-open-*.webp` bodies reduced from `56.25 MiB` decoded RGBA (`4 × 2560×1440`) to `34.22 MiB` (`22.03 MiB` GPU VRAM saved).
  - UI multiatlas (`scripts/build_ui_atlas.py`): pruned `btn-yard-totrack-{idle,pressed}` (`114 -> 112` frames), tightened MaxRects packing (`111.76 / 128 MiB` decoded RGBA, `-9.91 MiB` GPU VRAM).
  - Train atlas (`scripts/build_train_atlas.py`): converted `train.png` (`766,405` bytes) to lossless `train.webp` (`574,646` bytes; `191,759` bytes saved).
  - Build-time `contentBox` metadata emitted for Track mode buttons & Beat Lantern; fixed `src/components/Workshop.tsx` React hook lint warning and mocked `Gain`/`WaveShaper` in `tests/unit/tone-sound-port.test.ts`.
  - Phase 2 standalone check: `typecheck` `0` errors, `lint` `0` warnings, `54` files / `801` tests, `hwc-work` E2E `89 passed, 1 skipped`, `dist/` `102` files (`30,007,112` B), `dist-gh/` `102` files (`30,007,232` B).
- **Wave 1 UI/UX Overhaul (atop `7d8ad6e`):**
  - Riveted-brass AR-069 style buttons across chrome & cards (`btn-undo`, `btn-redo`, `btn-train-back`, `btn-train-on`, `btn-transport-play`, `btn-yard-edit`, `btn-yard-hitch`, `btn-yard-unhitch`, `btn-yard-remove`, `btn-workshop-paint`, hollow circular `paint-pot-rim`; retired `btn-yard-delete`).
  - UI multiatlas (`scripts/build_ui_atlas.py`): `123` frames, `2` pages (`ui-atlas-0.webp` `4,936,378` B, `ui-atlas-1.webp` `15,761,006` B; `126.05 / 128 MiB` decoded RGBA).
  - Workshop `PAINT` wall button + live active-car badge opening framed `2×5` steampunk Paint-Pot tray, dark-brass `CAR N / SPEED N` LCD gauge, and framed `START A NEW CAR` modal (`depth 35` above `depth 30` `START EMPTY` chip).
  - Warm golden-hour switchyard backdrop (`yard-scene-clean-v2.png` `1,759,997` B source, `1,586.58 kB` emitted WebP), painted side-view Yard cars (`track3/car-*.png`, `asLiveryCoat`, wheels, road number, joyful `trk-ride-*` crew, couplers), high-contrast dark-rimmed selection cradle, and contextual action-bar dimming.
  - Track `car-chooser.ts` (`btn-yard-edit`, `btn-track-tarp`, `btn-panel-close`), brass-framed `send-panel.ts`, beveled brass speed slider rail, and high-contrast `#ffe9b0` `HIDE`/`SHOW` labels.
  - `npm run typecheck`: `0` errors; `npm run lint`: `0` errors / `0` warnings; `npm test`: `54` files / `799` tests passed; `hwc-work` `PW_PORT=5298` full E2E: `89 passed, 1 skipped`, followed by `45 passed` across all `6` affected specs (`forgiving-controls`, `starter-beat`, `yard-active-selection`, `track-v3`, `track-release-evidence`, `v2-flow`) after final layout/contrast fixes.

| Wave 1 artifact | Files | Bytes |
|---|---:|---:|
| `dist/` | 102 | 36,445,722 |
| `dist-gh/` | 102 | 36,445,842 |

- **Wave 2 UI/UX Art & Tool Panels + Phase 3 Input/Monolith Cleanup (atop `bc6c11d`):**
  - Replaced all 6 offered voice effect icons (`fx-{reverse,pitch-up,pitch-down,robot,echo,crazy}.png`) and all 6 note bell icons (`tone-{do,re,mi,sol,la,do2}.png`, rising-size enameled brass bells) at `128×128` RGBA (`src/assets/sprites/icons/`), plus happy awake Workshop shelf characters (`inst-drums-{passive,hover}.png`, `inst-keys-{passive,hover}.png`, `inst-violin-{passive,hover,active}.png` at `576×768` RGBA with derived 3px golden-brass `-hover` rims).
  - UI multiatlas (`scripts/build_ui_atlas.py`): `123` frames, `2` pages (`ui-atlas-0.webp` `5,422,324` B `4095×4082`, `ui-atlas-1.webp` `15,361,990` B `3960×4037`; `130,809,240` bytes = `124.75 / 128 MiB` decoded RGBA).
  - Split `src/game/tool-panels.ts` into `src/game/panels/{panel-chrome,voice-panels,pads-panel,percussion-panel,magic-panel,melody-panel}.ts` with a pure barrel at `src/game/tool-panels.ts`; rebuilt Sound Pads (`PadsToolPanel`) inside full-screen `PERCUSSION_FRAME` + `0x211e24` slate with brass shelf bars, painted `pad-key` keycaps, numeral badges for recordings, and `0xffd166` `inCar` latch rings + `✓` badges; added drawn vector waveform curves + active latch on Magic Pad; replaced Percussion row mute emoji with vector speaker glyph; removed raw emojis across all panel titles/buttons and `Workshop.tsx`.
  - Phase 3 cleanup: unified `bindRelease` across all scenes and UI controls via Phaser-free `src/game/press.ts` + `src/game/chip-key.ts`, extracted pure buffer DSP/key ops from `tone-sound-port.ts` into `src/adapters/audio-buffer-ops.ts`, and extracted `src/game/track/{track-greybox,track-terrain-math}.ts` from `TrackV3Scene.ts`.
  - Verification (`hwc-work`, `PW_PORT=5298`): `npm run typecheck` `0` errors, `npm run lint` `0` errors / `0` warnings, `npm test` `56` files / `807` tests passed, full Playwright E2E `89 passed, 1 skipped` (`2.3m`), all 6 `1280×720` Wave 2 screenshots visually inspected with `0` browser errors.

| Wave 2 artifact | Files | Bytes | Checksum (SHA-256) |
|---|---:|---:|---|
| `dist/` | 102 | 36,535,863 | — |
| `dist-gh/` | 102 | 36,535,983 | `index.html`: `912ec52e…` / `index-COySb4aU.js`: `b17ba71e…` |

- **Universal Keyboard & Gamepad Play (atop `5bfb486`):**
  - Added auto-switching keyboard + Web Gamepad API navigation and playback across `BootGate`, `StorageNotice`, all scenes (`MapScene`, `WorkshopScene`, `YardScene`, `TrackV3Scene`, `TrackScene`), modals (`Paint Box`, `Car Picker`, `Chalkboard`, `car-chooser`, `SendSongPanel`), and all tool panels (`src/game/input/{spatial-focus,gamepad-poller,focus-navigator}.ts`, `"transport-toggle"` in `EventBus.ts`). Focus stays hidden for mouse/touch (`pointerdown` or `pointermove > 12 px` deactivates immediately) and renders a high-contrast golden-brass focus ring (or orange-amber grab indicator with side pips on `Melody` knobs/fader and `Track` speed slider) when driven by keyboard or controller.
  - Local + `hwc-work` (`PW_PORT=5298`): `typecheck` `0` errors, `lint` `0` warnings, `vitest` `58` files / `816` tests passed (adding `tests/unit/{spatial-focus,gamepad-poller}.test.ts` `9/9`), `npm run build` (`check:notices`, `tsc`, `vite build`, `build:gh`, `check:no-editor`, `check:pwa`, `104` precache entries), `91 passed, 1 skipped` full E2E before final `isRectLike` `contentHitRect` tightening followed by `7 passed` (`universal-input.spec.ts` + `forgiving-controls.spec.ts`) and visual inspection of `input-focus-{workshop,pads,melody-grab}.png` (`0` errors).

| Universal Input artifact | Files | Bytes | Checksum (SHA-256) |
|---|---:|---:|---|
| `dist/` | 102 | 36,553,237 | — |
| `dist-gh/` | 102 | 36,553,357 | `index.html`: `d3817e32…` / `index-DacudYG9.js`: `007ae75c…` |

The image checker regenerates into a temporary directory and compares JSON and
decoded PNG pixels. Regeneration uses the pinned Python requirements:

```sh
uv run --with-requirements scripts/requirements-ui-atlas.txt python scripts/build_ui_atlas.py
uv run --with-requirements scripts/requirements-ui-atlas.txt bash scripts/check-ui-atlas-fresh.sh
```

Normal release checks remain `npm run typecheck`, `npm test`, `npm run lint`,
`npm run build`, and the affected browser journeys. Pin all three Playwright
ports when another project may already own the defaults:

```sh
PW_PORT=5198 PW_PWA_PORT=4197 PW_PWA_UPDATE_PORT=4198 npm run test:e2e
```

## Retained provenance constraints

- The accepted AR-060F/AR-060T runtime PNGs remain intact. The original flatcar
  helper input is still covered by the handoff in `ART_REQUESTS.md`.
- Signal, smoke and tarp atlas regeneration provenance is still incomplete.
  Preserve those load-bearing outputs until source ownership is resolved.
- The shared-game design remains intentional; see
  `design/PERF_SINGLE_PHASER_GAME.md`. Smaller runtime assets must not reintroduce
  a new game/context on each navigation.
