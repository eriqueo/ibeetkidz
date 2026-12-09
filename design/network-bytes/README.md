# iBeetKidz network byte reduction

**The final build reduced the equally weighted HTTP transfer by 50.108%.** Summed across the eight workflow and cache cells, the medians fell from 221,299,988 to 110,411,135 bytes, saving 110,888,853. Median cold HTTP exchanges went from 108 to 112. Each cold visit completed the full offline install. Every original and final warm visit repeated the action with zero HTTP bytes. Every one of the five paired blocks crossed 50%, ranging from 50.10788% to 50.10826%. [Paired totals](paired-runs.csv)

| Median HTTP bytes | Original cold | Final cold | Original warm | Final warm | Cold saving |
|---|---:|---:|---:|---:|---:|
| Workshop edit and reopen | 55,324,997 | 27,602,814 | 0 | 0 | 27,722,183 |
| Track playback | 55,324,997 | 27,602,814 | 0 | 0 | 27,722,183 |
| Yard save and reload | 55,324,997 | 27,602,693 | 0 | 0 | 27,722,304 |
| WAV export | 55,324,997 | 27,602,814 | 0 | 0 | 27,722,183 |

## What a visit includes

The original two-workflow study used the Workshop and Track at commit `3907a53139843dd6e46e41ee1833ae7f12635c1c`. Before changing the first candidate further, we reran the original, froze the following four journeys and kept them fixed across all subsequent builds. Reopening a saved song and playing it take place in the Workshop and Track. The game stores projects on device and exposes no account or separate Stage screen. [Four-workflow baseline captured before the follow-up edits](frozen-baseline.jsonl.gz)

| Journey | Actions at 1280 × 720, from the Map after Tap to Start | Required output on cold and repeat visits |
|---|---|---|
| Workshop edit and reopen | Open Workshop (245,300), tap faster (1130,642) | Tempo increases. The next launch must read the previously saved tempo before editing again. |
| Track playback | Open Track (1000,335), tap RIDE (636,74), play one second, tap again | Audio transport goes to started, then stopped. |
| Yard save and reload | Open Yard (675,305), tap HITCH (500,640) | The persisted project contains two cars, then three after relaunching and hitching again. |
| Export a song | Open Track, tap SEND SONG (1036,74), tap SAVE (640,404) | A browser download named my-train-song.wav contains RIFF/WAVE, the declared length matches the file, and the sample area contains signal. |

Each journey starts in a new Chromium storage context. Cold includes the first action, service-worker activation and the offline install. Warm opens a new tab in the same context, inside the ten-minute HTTP cache lifetime, and repeats the action. The harness waits for worker readiness, 1.5 seconds of observation, and zero pending responses before recording either visit. It holds the viewport, data, timing, compression and install conditions constant across builds. Real-user workflow frequencies and cold/warm frequencies were unavailable. Each of the eight cells has equal weight. The score is the mean of the five-run medians for those cells. The reported reduction is one minus candidate score divided by initial score.

We served the real root production distribution over loopback HTTP/1.1 on Linux, using Chromium 156.0.8078.79 with SwiftShader, Playwright 1.61.0, Node 24.22.1 and Vite 6.4.6. The origin reconstructs each GET request line and raw header block and records the completed response socket-byte delta, including headers and encoded body. Text uses gzip level 6. Images, fonts and other binary assets travel as emitted. The counters include page and service-worker traffic, repeated requests and update checks. Browser-cache hits cost zero wire bytes. Unexpected requests, page failures, external HTTP requests and WebSocket connections fail the run. The captures contained no API calls, third-party resources, network audio, streaming connections or WebSockets. TCP/IP, TLS and public-CDN behavior are outside this local measurement. The generated WAV stays local.

Five interleaved blocks each ran original → stronger lossless encoding → pressed cards → shared scenery → bounded scenery. A separate five-block run alternated the rectangular-atlas and stronger-encoder builds. A Track interaction timed out in the first rectangle attempt. In the fifth shared-scenery block the runner received SIGTERM after writing the observations and before recording successful exit. We discarded both attempts and reran their full profiles. See the raw captures for run-to-run variation, including service-worker update requests on some warm repeats.

## Where the bytes went

| Cold Track transfer | Original | After first PR | Final |
|---|---:|---:|---:|
| UI atlas pages | 41,571,414 | 20,455,144 | 15,532,361 |
| Track scenery and ride art | 4,503,314 | 4,503,314 | 3,326,111 |
| Scene backdrops | 4,329,372 | 4,329,372 | 4,106,028 |
| Workshop open cars and front layers | 3,334,575 | 3,334,575 | 3,048,783 |
| Other sprite sheets and atlas manifests | 729,478 | 729,350 | 729,902 |
| JavaScript and workers | 667,863 | 667,910 | 670,650 |
| App icons | 105,932 | 105,932 | 105,932 |
| Fonts | 62,685 | 62,685 | 62,685 |
| HTML CSS and metadata | 20,364 | 20,364 | 20,362 |
| **Total HTTP bytes** | **55,324,997** | **34,208,646** | **27,602,814** |

The 13,753,502 bytes outside the first PR’s UI atlas break down in the eight remaining rows. The atlas still contributes the largest single saving in the follow-up. The font, icon and audio findings include the install even when no scene requested the file directly.

The separate scene backdrops are the Map, Workshop, Yard and optional oval Track. The Workshop assembles open car bodies and foregrounds from separate artwork. The side-scroller loads terrain, the train, HUD and environment textures from the release manifest. The UI atlas feeds named Phaser frames across all scenes. Workbox also consumes the release files to make later scenes available offline. The [per-resource ledger](resources.csv) gives transfer counts, request bytes and response bytes for the median cold Track run at each stage. The [workflow ledger](workflows.csv) includes the five-run ranges and request counts for every cold and warm cell.

| Build and standalone review | Median cold Track bytes | Saved from preceding layer | Cumulative reduction in weighted score |
|---|---:|---:|---:|
| Original game | 55,324,997 | — | 0.000% |
| [Content-addressed rectangular UI pages (#34)](https://github.com/eriqueo/ibeetkidz/pull/34) | 34,208,646 | 21,116,351 | 38.168% |
| [Stronger lossless WebP (#35)](https://github.com/eriqueo/ibeetkidz/pull/35) | 33,392,858 | 815,788 | 39.642% |
| [Reconstruct pressed controls (#36)](https://github.com/eriqueo/ibeetkidz/pull/36) | 28,832,964 | 4,559,894 | 47.884% |
| [Shared mirror images and sampled tunnel rows (#37)](https://github.com/eriqueo/ibeetkidz/pull/37) | 28,016,453 | 816,511 | 49.360% |
| [Bounded scenery encoding (#38)](https://github.com/eriqueo/ibeetkidz/pull/38) | 27,602,814 | 413,639 | 50.108% |

### Atlas, scene art and code

* The initial two native lossless WebP (VP8L) atlas pages were fetched by both Phaser and the installer. Content-addressed rectangular pages let them share the download. All 123 frame names, logical sizes, trim offsets and visible source pixels matched. Cropping already removed 18,431,313 pixels from the 48,539,601 logical frame pixels. There were no two identical complete trimmed frames.
* We tried cwebp lossless at maximum effort and oxipng at maximum effort with metadata stripped on 90 release image files. Taking only improvements, the respective on-disk opportunities were 952,665 and 356,623 bytes, or 973,868 bytes choosing the best per file. The shipped encoder change saved 815,788 bytes on the median cold Track transfer. Across all 27 frames with at most 256 colors, indexed PNG with exact transparency took 1,429,442 bytes versus 1,186,992 bytes as individual lossless WebPs. PNG was larger for each frame. [Per-file encoders](lossless-encoders.csv) · [Indexed frames](indexed-frames.csv)
* Seventeen pressed controls can be reconstructed exactly from their idle art, original alpha and the authored press transform. The packer checks every channel before using it, and falls back to authored bytes for a changed pair. The native WebP decode is followed by a worker or main-thread canvas reconstruction on three pages. This trades client CPU and transient canvas memory for transfer bytes. Whole-page comparisons against native images matched in Chromium, Firefox 148.0.2 and Linux WebKit 26.4, on both decoding paths. Physical iPad CPU, memory and latency were outside this byte experiment.
* Some controls are oversampled at the test viewport. For example, Track RIDE uses 434 × 488 source pixels for about 93 × 105 screen pixels. Yard HITCH uses 440 × 488 for about 81 × 90. The build retains source detail at larger render sizes. The Workshop map does not spawn every instrument state directly. The pads family also supplies Tone car liveries. The optional oval Track still uses the older Track backdrop and sheets. The large track-v3-world.png authoring reference was absent from the release and incurred zero transfer.
* The release packer proves the tunnel mouth and bridge banks are exact horizontal mirrors before sharing the left asset URL. The renderer flips the right instance. Where the tunnel roof and wall use only particular source bands, the build keeps the sampled rows, wrap edges, filtering margins and original tile dimensions. The verification checks 72 prior standalone images against their final equivalents.
* Six images use native near-lossless WebP. The build compares every decoded pixel, requires identical alpha, limits each visible 8-bit RGB channel to one level of error, and keeps lossless if either check or the size test fails. These images save 413,642 encoded payload bytes. Per-image SSIMULACRA2 results on black, gray and white range from 94.1595 to 96.7346. [Six-image measurements](scenery-quality.csv)
* The seven distinct JavaScript and worker files totaled 2,629,714 uncompressed, 660,538 at gzip level 6 and 537,622 at Brotli level 11. The minified Phaser bundle alone took 381,351 bytes gzipped. Phaser's packaged arcade-only build was 323,113 gzipped versus 357,082 for its packaged full ESM build. Those two sizes are standalone encoder comparisons, outside the workflow score. The running build retains Phaser, Tone and its current renderer. The two WOFF2 fonts are precached. There were no sample files to transcode, shorten or deduplicate. [JavaScript encodings](javascript-encoders.csv)

### What changed on screen

A GPU readback of 64 × 56 patches on RIDE and HITCH showed both pressed states changing. Between the rectangular layout before card reconstruction and the final build, all four idle/pressed patches matched byte-for-byte. Compared with the original two-page layout, 114–232 pixels per patch sampled a neighboring texel at a few screen rows or columns after atlas repacking. The frame contents and registrations still matched. This is a small raster difference in addition to the six bounded scenery encodes.

![Left original, right final. From top to bottom, Track RIDE idle, Track RIDE pressed, and Yard HITCH idle. Crops enlarged threefold.](hud-samples.png)

The release-level terrain check uses actual canvas taps on the bridge and tunnel controls in the original and final builds. It checks visible bridge piers and both bank orientations, the entry mouth, the fully enclosed interior with visible lamps, the exit mouth and the return to daylight. The image below shows the final build during that check.

![Train inside the tunnel with the ride running in the final production build.](tunnel.webp)

### Delaying offline installation

A separate instrumented run held registration until the same foreground action completed, then released the real worker and waited for installation. The next visit repeated the action. These real HTTP counts are diagnostic and do not enter the score.

| Journey | Foreground bytes | Additional install bytes | Full cold bytes | Warm bytes |
|---|---:|---:|---:|---:|
| Workshop | 19,158,804 | 8,444,399 | 27,603,203 | 0 |
| Track | 21,099,499 | 6,510,359 | 27,609,858 | 3,184 |
| Yard | 19,625,393 | 7,979,504 | 27,604,897 | 3,184 |
| Export | 21,099,499 | 6,510,359 | 27,609,858 | 3,184 |

The 3,184-byte warm transfers were service-worker update checks. Deferral helped foreground bytes but supplied no whole-install saving. The shipped candidate keeps the normal offline installation boundary. [Delayed-install capture](delayed-install.jsonl.gz)

## Reproduce

Build each revision from its committed lockfile. The following Bash example uses the final report checkout for the measurement script. Chromium must be the same executable for every run. The example uses fresh directories, so it can also run with the report PR checked out.

```bash
tip=$PWD
bench=$(mktemp -d)
git fetch origin
export CHROME=$(command -v chromium)
for ref in base:3907a53 rect:81e4f6d z9:28bc280 cards:911d1ae scenery:ae275f8 bounded:8197a12; do
  stage=${ref%%:*}
  git worktree add --detach "$bench/$stage" "${ref#*:}"
  (cd "$bench/$stage" && npm ci && npm run build)
done
(cd "$tip" && npm ci)
for i in 1 2 3 4 5; do
  for stage in base z9 cards scenery bounded; do
    node "$tip/scripts/measure-wire.mjs" "$bench/$stage/dist" "$stage-$i" >> "$bench/main.jsonl" || exit 1
  done
done
for i in 1 2 3 4 5; do
  for stage in rect z9; do
    node "$tip/scripts/measure-wire.mjs" "$bench/$stage/dist" "$stage-$i" >> "$bench/encoders.jsonl" || exit 1
  done
done
node --input-type=module - "$bench" <<'JS'
import fs from "node:fs";
import { gzipSync } from "node:zlib";
const root = process.argv[2];
const read = name => fs.readFileSync(root + "/" + name, "utf8").trim().split("\n");
const rect = read("encoders.jsonl").filter(line => JSON.parse(line).label.startsWith("rect-"));
fs.writeFileSync(root + "/captures.jsonl.gz", gzipSync([...read("main.jsonl"), ...rect].join("\n") + "\n"));
JS
node "$tip/design/network-bytes/summarize.mjs" "$bench/captures.jsonl.gz" "$bench"
node "$tip/scripts/measure-wire.mjs" "$bench/bounded/dist" delayed --stage-install
node "$tip/design/network-bytes/verify-terrain.mjs" "$bench/base/dist" "$bench/bounded/dist"
python "$tip/design/network-bytes/verify-art.py" "$bench/base/dist" \
  "$tip/public/assets/spritesheets" "$bench/z9/dist" "$bench/scenery/dist" "$bench/bounded/dist"
```

The art check uses Pillow and NumPy. To recompute the score without rebuilding or replaying, pass the committed [capture](captures.jsonl.gz) and an existing output directory to `summarize.mjs`. It verifies that every reported cell has five distinct runs and each sample reconciles with its requests. [Earlier alternating encoder runs](encoder-pairs.jsonl.gz) are also included. Captures contain static resource names, lengths and workflow labels only.

To repeat the whole-page comparison in multiple engines, place this temporary Playwright config in the built final checkout and run `npx playwright test --config=atlas-engines.config.ts` there with matching Playwright browsers installed. The test reads the release pages in `dist-gh` and compares them to the toolchain's unmodified atlas.

```ts
import { defineConfig } from "@playwright/test";
import config from "./playwright.config";

export default defineConfig({
  ...config,
  testMatch: "**/atlas-delivery.spec.ts",
  projects: (["chromium", "firefox", "webkit"] as const).map(browserName => ({
    name: browserName, use: { browserName },
  })),
});
```

## Release verification

The repository gate passed on each optimization layer, including typecheck, lint, 844 unit tests, sprite alpha, atlas freshness, both release bases and the PWA build checks. The release checks on the initial layers drove four Playwright cases covering both Pages URL forms, offline Track startup and upgrades. Each layer from the pressed controls onward passed those four plus the native-image atlas comparison. The final measured root and Pages artifacts matched the gated build byte-for-byte. The two terrain journeys above ran on actual built files.

To rerun the release gate and the five browser checks, start in the final product checkout:

```sh
nix-shell -p nodejs 'python3.withPackages (ps: [ ps.pillow ps.numpy ])' --run ./check
PW_PORT=5902 PW_PWA_PORT=5903 PW_PWA_UPDATE_PORT=5904 npx playwright test \
  atlas-delivery.spec.ts built-artifact.spec.ts pwa-offline.spec.ts pwa-update.spec.ts
```

For these repeated local builds, identical Sharp encoding inputs, options and library versions could reuse an encoder result. The table is based on served release bytes. The normal uncached build commands above reproduce the artifacts. The main-targeted PR runs GitHub checks. The repository's branch filters exclude the stacked PR bases, which received the local checks recorded here.
