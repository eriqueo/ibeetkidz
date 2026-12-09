// Three-Zone UI sprite manifest + loader + content-aware placement.
//
// The v2→v3 refactor moved the scenes' static chrome off baked-in base-plate art
// and onto STANDALONE sprites placed by Tiled data:
//   - panels     (panel-header / panel-transport): the Top Bar + Bottom Bar plates
//   - buttons    (btn-*): idle ⇄ pressed on press, emit an EventBus action
//   - instruments(inst-*): passive → hover → active state art in the Field
//
// Every sprite is authored on a FIXED canvas with transparent padding, and each
// state variant (idle/pressed, passive/hover/active) shares that canvas — so a
// state swap is a texture change with NO reposition (the artist positioned each
// variant within the shared canvas; e.g. the "active" instrument is drawn bigger,
// which reads as a pop). We place the sprite ONCE using the BASE variant's opaque
// content box so the visible art lands on its Tiled rect regardless of padding.
//
// This module is the single source of truth for "where does this UI texture come
// from" + "how much of its canvas is real art". It stays Phaser-free except for
// the two functions that take a `scene`/`image`, mirroring assets.ts. URLs are
// STATIC `new URL(...)` literals (never a `${}` template) so Vite ships only these
// files, not a glob of the whole directory — see the note in assets.ts.
import type Phaser from "phaser";
import type { CardPair } from "./card-codec.ts";
import { decodeCards } from "./decode-cards.ts";
import { publicAssetUrl } from "./assets.ts";
import trackControls from "../assets/track-controls.json";

// All chrome art ships in ONE packed multiatlas (public/assets/spritesheets/
// ui-atlas.*, rebuilt by scripts/build_ui_atlas.py). Frame names equal the
// source file stems, so the state maps below reference frames directly.
export const UI_ATLAS_KEY = "ui-atlas";

/** Normalized opaque-content box within a sprite's own canvas, `[x0,y0,x1,y1]`. */
export type ContentBox = readonly [number, number, number, number];

/** A UI sprite: its per-state texture keys + the base state's content box. The
 *  texture KEY equals the file stem (e.g. "btn-play-idle") so it is trivially
 *  derivable and stable across the manifest. */
export interface UiSpriteDef {
  /** state name → ui-atlas FRAME name (the state machine the engine swaps). */
  readonly states: Readonly<Record<string, string>>;
  /** the default/rest state key (idle / passive). */
  readonly base: string;
  /** opaque content box of the BASE state, used for placement. */
  readonly content: ContentBox;
  /** panels stretch to fill their rect; buttons/instruments scale uniformly. */
  readonly stretch: boolean;
  /** crop the drawn texture to the content box (for canvases whose padding is
   *  OPAQUE junk — e.g. the RGB yard strip's black margins — rather than
   *  transparent). Placement math is unchanged; only the drawn region shrinks. */
  readonly crop?: boolean;
}

// Icon key-caps are near-square with a uniform ~13% transparent margin; the
// measured per-file boxes are noisy (stray glow pixels), so a shared box is both
// simpler and steadier across the idle/pressed pair. Labelled steampunk plaques
// (newcar / sendtoyard / picker tiles) are landscape and pass their own box.
const BUTTON_CONTENT: ContentBox = [0.13, 0.13, 0.87, 0.87];
/** Accepted rich artwork, exact source identity and measured registrations live
 * together. The build checks each state's alpha bounds against this manifest. */
function trackControlDef(id: keyof typeof trackControls.controls): UiSpriteDef {
  const control = trackControls.controls[id];
  const states = Object.fromEntries(Object.entries(control.states).map(([state, source]) => [state, source.frame]));
  return {
    states,
    base: states[control.base]!,
    content: control.content as unknown as ContentBox,
    stretch: false,
  };
}

/** Normalized empty display area, measured on the accepted SPEED source. */
export const TRACK_SPEED_WINDOW = trackControls.speedWindow;

function buttonDef(id: string, opts: { pressed?: boolean; content?: ContentBox } = {}): UiSpriteDef {
  const idleKey = `${id}-idle`;
  const states: Record<string, string> = { idle: idleKey };
  if (opts.pressed ?? true) states["pressed"] = `${id}-pressed`;
  return { states, base: idleKey, content: opts.content ?? BUTTON_CONTENT, stretch: false };
}

// Car-type picker tiles: an idle art plus (boxcar only) a `selected` highlight.
function pickerDef(type: string, content: ContentBox, selected = false): UiSpriteDef {
  const idleKey = `btn-picker-${type}-idle`;
  const states: Record<string, string> = { idle: idleKey };
  if (selected) states["selected"] = `btn-picker-${type}-selected`;
  return { states, base: idleKey, content, stretch: false };
}

function instrumentDef(id: string, content: ContentBox): UiSpriteDef {
  const p = `${id}-passive`, h = `${id}-hover`, a = `${id}-active`;
  return { states: { passive: p, hover: h, active: a }, base: p, content, stretch: false };
}

function panelDef(id: string, content: ContentBox): UiSpriteDef {
  return { states: { base: id }, base: id, content, stretch: true };
}


/** The full Three-Zone UI sprite manifest, keyed by base id (= Tiled `sprite`). */
export const UI_SPRITES: Readonly<Record<string, UiSpriteDef>> = {
  // Workshop top-bar & wall controls.
  "btn-newcar": buttonDef("btn-newcar", { content: [0.098, 0.179, 0.901, 0.81] }),
  "btn-workshop-paint": buttonDef("btn-workshop-paint", { content: [0.0781, 0.0234, 0.9219, 0.9766] }),
  "paint-pot-rim": {
    states: { base: "paint-pot-rim" },
    base: "paint-pot-rim",
    content: [0.0352, 0.0312, 0.9648, 0.9688],
    stretch: false,
  },
  // AR-016: sends the finished car off to the Yard (slide-out + nav).
  "btn-send-to-yard": buttonDef("btn-send-to-yard", { content: [0.099, 0.179, 0.901, 0.811] }),
  // Car-type picker tiles (shown in the dropdown the New Car button toggles).
  "btn-picker-boxcar": pickerDef("boxcar", [0.039, 0.255, 0.961, 0.719], true),
  "btn-picker-tanker": pickerDef("tanker", [0.027, 0.242, 0.973, 0.733]),
  "btn-picker-hopper": pickerDef("hopper", [0.018, 0.225, 0.982, 0.748]),
  "btn-picker-flatcar": pickerDef("flatcar", [0.036, 0.261, 0.964, 0.714]),
  // Transport controls are shared by Workshop + Track. The rich AR-069 cards
  // use the accepted source registrations; Wave 1 brass cards cover UNDO, REDO,
  // Yard scroll arrows, and PLAY.
  "btn-undo": buttonDef("btn-undo", { content: [0.0762, 0.0234, 0.9219, 0.9766] }),
  "btn-redo": buttonDef("btn-redo", { content: [0.0762, 0.0234, 0.9219, 0.9766] }),
  "btn-train-back": buttonDef("btn-train-back", { content: [0.0762, 0.0234, 0.9219, 0.9766] }),
  "btn-train-on": buttonDef("btn-train-on", { content: [0.0762, 0.0234, 0.9219, 0.9766] }),
  "btn-transport-stop": trackControlDef("btn-transport-stop"),
  "btn-transport-play": buttonDef("btn-transport-play", { content: [0.0762, 0.0234, 0.9219, 0.9766] }),
  "btn-transport-loop": trackControlDef("btn-transport-loop"),
  "btn-transport-slow": trackControlDef("btn-transport-slow"),
  "btn-transport-fast": trackControlDef("btn-transport-fast"),
  // Track: the dedicated rich RIDE card (golden loco, baked label).
  "btn-track-ride": trackControlDef("btn-track-ride"),
  // AR-043: the painted CLEAR plaque that retires the Track header's keycap
  // fallback. AR-020: the SEND SONG plaque on the oval Track's header.
  "btn-track-clear": trackControlDef("btn-track-clear"),
  "btn-send-song": trackControlDef("btn-send-song"),
  "btn-track-tarp": trackControlDef("btn-track-tarp"),
  "track-speed-readout": trackControlDef("track-speed-readout"),
  // AR-057: the shared tool-panel chrome — a recessed ✕ socket and the wide
  // DONE plaque, in the same slot on every machine. Boxes measured off the
  // delivered idle PNGs.
  "btn-panel-close": buttonDef("btn-panel-close", { content: [0.2031, 0.1523, 0.8008, 0.7949] }),
  "btn-panel-done": buttonDef("btn-panel-done", { content: [0.2939, 0.2618, 0.7109, 0.7206] }),
  // AR-054: the neutral, tintable percussion keycap. `seated` is the pressed-in
  // socket with the gold selected tick, so this pair is a two-state sprite the
  // pad shelf swaps per cell rather than an idle/pressed press animation.
  "pad-key": {
    states: { idle: "pad-key-idle", seated: "pad-key-seated" },
    base: "pad-key-idle",
    content: [0.0449, 0.0215, 0.9922, 0.9961],
    stretch: false,
  },
  // Yard bottom-bar riveted brass action cards (matching CLEAR).
  "btn-yard-edit": buttonDef("btn-yard-edit", { content: [0.0742, 0.0234, 0.9238, 0.9766] }),
  "btn-yard-hitch": buttonDef("btn-yard-hitch", { content: [0.0703, 0.0234, 0.9297, 0.9766] }),
  "btn-yard-unhitch": buttonDef("btn-yard-unhitch", { content: [0.0723, 0.0234, 0.9277, 0.9766] }),
  "btn-yard-remove": buttonDef("btn-yard-remove", { content: [0.0742, 0.0234, 0.9258, 0.9766] }),
  // Cross-scene navigation: rich MAP card and existing landscape plaques.
  // The unchanged plaques retain their measured solid-alpha content boxes.
  // Only MAP has pressed art so far (ART_REQUESTS AR-006 covers the rest).
  "btn-nav-map": trackControlDef("btn-nav-map"),
  "btn-nav-workshop": buttonDef("btn-nav-workshop", { pressed: false, content: [0.044, 0.254, 0.965, 0.703] }),
  "btn-nav-yard": buttonDef("btn-nav-yard", { pressed: false, content: [0.049, 0.225, 0.951, 0.733] }),
  "btn-nav-track": buttonDef("btn-nav-track", { pressed: false, content: [0.067, 0.255, 0.948, 0.734] }),
  // Field instruments. Boxes measured from each PASSIVE PNG's alpha bbox above a
  // threshold of 40 — the raw bbox is inflated by two or three stray chroma-key
  // pixels (alpha 1-33, magenta and green) that AR-024 left in the bottom row of
  // several files. Thresholding excludes those without touching real
  // anti-aliasing; measuring raw would push the box to the canvas edge and draw
  // every one of these sprites too small.
  //
  // Passive is the reference for all three states on purpose: `active` is drawn
  // deliberately LARGER inside the same canvas, so sharing the passive box is
  // what produces the pop on press. Do not re-measure per state.
  "inst-drums": instrumentDef("inst-drums", [0.054, 0.286, 0.96, 0.776]),
  "inst-guitar": instrumentDef("inst-guitar", [0.085, 0.251, 0.875, 0.868]),
  "inst-keys": instrumentDef("inst-keys", [0.064, 0.336, 0.934, 0.913]),
  "inst-magic": instrumentDef("inst-magic", [0.038, 0.34, 0.972, 0.97]),
  "inst-mic": instrumentDef("inst-mic", [0.094, 0.285, 0.866, 0.902]),
  "inst-pads": instrumentDef("inst-pads", [0.04, 0.257, 0.958, 0.876]),
  // AR-045: the conductor — the whole-train view's character. Content box
  // measured off inst-conductor-passive.png (bbox 393x591+92+81 on 576x768).
  "inst-conductor": instrumentDef("inst-conductor", [0.16, 0.105, 0.842, 0.875]),
  "inst-violin": instrumentDef("inst-violin", [0.092, 0.26, 0.858, 0.898]),
  "inst-piano": instrumentDef("inst-piano", [0.031, 0.23, 0.939, 0.794]),
  // Zone plates (stretched to their Tiled rect, like the legacy Yard/Track panels).
  // Header/transport PNGs are pre-trimmed (whole canvas = content); the
  // yard actions plate carries transparent margins, so it passes a measured box.
  "panel-header-v2": panelDef("panel-header-v2", [0, 0, 1, 1]),
  "panel-transport-v2": panelDef("panel-transport-v2", [0.0164, 0.2066, 0.981, 0.7283]),
  "panel-yard-actions": panelDef("panel-yard-actions", [0.021, 0.325, 0.979, 0.672]),
  // AR-016: the sequencer chalkboard mounted in the car's interior void. Placed
  // by the WorkshopScene (anchored to the car sprite), not by a Tiled rect.
  "sequencer-chalkboard": panelDef("sequencer-chalkboard", [0.068, 0.075, 0.931, 0.911]),
  // AR-016 instrument editor: the framed panel (note canvas + baked control
  // deck) and its movable controls. Placed by the editor tool panel, not Tiled.
  "panel-editor": { states: { base: "panel-editor" }, base: "panel-editor", content: [0.03, 0.023, 0.969, 0.973], stretch: false },
  // AR-050: the frog's drum-machine plate. Content box measured off the
  // delivered PNG (bbox 1466x1074+35+36 on 1536x1152).
  "panel-percussion": { states: { base: "panel-percussion" }, base: "panel-percussion", content: [0.0228, 0.0313, 0.977, 0.964], stretch: false },
  // AR-051: the three remaining painted machine faces. Same contract as the
  // percussion plate — contain-fit, NOT stretched, so the recesses the engine
  // controls mount into keep their authored proportions. Boxes measured off
  // each delivered PNG's alpha bbox (threshold 40) at 1536x1152.
  "panel-voice": { states: { base: "panel-voice" }, base: "panel-voice", content: [0.0221, 0.0304, 0.9779, 0.9679], stretch: false },
  "panel-keys": { states: { base: "panel-keys" }, base: "panel-keys", content: [0.0228, 0.0339, 0.9779, 0.9696], stretch: false },
  "panel-magic": { states: { base: "panel-magic" }, base: "panel-magic", content: [0.0208, 0.0286, 0.9792, 0.9696], stretch: false },
  "knob-wobble": { states: { base: "knob-wobble" }, base: "knob-wobble", content: [0.111, 0.074, 0.887, 0.891], stretch: false },
  "knob-crunch": { states: { base: "knob-crunch" }, base: "knob-crunch", content: [0.107, 0.088, 0.891, 0.9], stretch: false },
  // AR-026 delivered the pair: idle = lever down + OFF plaque, on = lever up +
  // ON plaque. The melody editor swaps frames; no mirrored-lever overlay left.
  "toggle-double": { states: { idle: "toggle-double-idle", on: "toggle-double-on" }, base: "toggle-double-idle", content: [0.199, 0.102, 0.799, 0.865], stretch: false },
  "fader-handle": { states: { base: "fader-handle" }, base: "fader-handle", content: [0.189, 0.316, 0.811, 0.662], stretch: false },
} as const;

/** The chalkboard's inner slate surface (where the note grid draws), normalized
 *  to the sequencer-chalkboard canvas — inside the wooden frame + chalk tray. */
export const CHALKBOARD_SLATE: ContentBox = [0.115, 0.14, 0.885, 0.82];

/**
 * AR-054's painted icon frame for a built-in sound, by catalogue `assetId`.
 *
 * The frame name is DERIVED, not tabulated: the drum ids are the file stems
 * (`kick` → `drum-kick`) and the tone ids differ only by the catalogue's
 * `note-` prefix (`note-do` → `tone-do`). A hand-written id→frame table would
 * be a second copy of the catalogue, and it would rot the first time a sound is
 * added.
 *
 * This returns a NAME, not a promise that the art exists — whether AR-054 drew
 * it is a question only the atlas can answer, so the drawing site checks with
 * `hasUiFrame` and keeps its emoji when the answer is no. Null here means the
 * lane has no built-in sound at all (a recording), which no icon can name.
 */
export function soundIconFrame(assetId: string | undefined): string | null {
  if (!assetId) return null;
  return assetId.startsWith("note-")
    ? `tone-${assetId.slice("note-".length)}`
    : `drum-${assetId}`;
}

/** True when the loaded chrome atlas carries `frame`. The atlas is the only
 *  honest answer to "did the artist draw this yet". */
export function hasUiFrame(scene: Phaser.Scene, frame: string | null | undefined): boolean {
  if (!frame || !scene.textures.exists(UI_ATLAS_KEY)) return false;
  return scene.textures.get(UI_ATLAS_KEY).has(frame);
}

/** Load the packed chrome multiatlas (idempotent). ONE atlas serves every
 *  scene — a handful of requests instead of ~38 per view switch, and the
 *  browser cache makes later navigations free. Call from a scene's `preload`. */
export function loadUiSprites(scene: Phaser.Scene): void {
  if (!scene.textures.exists(UI_ATLAS_KEY)) {
    decodeAtlasPagesOffThread(scene);
    // Both arguments are `public/` paths and BOTH must carry the deploy base.
    // The 3rd argument is Phaser's `path`: the atlas JSON lists its pages as
    // bare filenames ("ui-atlas-0.png"), and the loader prepends this path to
    // each (`Loader.setPath` appends the separating "/" itself, so no trailing
    // slash here). Left document-relative, the pages 404 whenever the document
    // base isn't the app directory — see `publicAssetUrl` in assets.ts.
    scene.load.multiatlas(
      UI_ATLAS_KEY,
      publicAssetUrl("assets/spritesheets/ui-atlas.json"),
      publicAssetUrl("assets/spritesheets"),
    );
  }
}

/** `Phaser.Loader.FILE_PROCESSING`. A literal because this module imports
 *  Phaser as a type only (unit tests load it without a browser). */
const FILE_PROCESSING = 14;

interface PageFile {
  key: string;
  type: string;
  state: number;
  data: unknown;
  multiFile?: { key: string; files: { data?: { textures?: { image: string; derivedCards?: CardPair[] }[] } }[] };
  xhrLoader?: { response: unknown };
  onProcess: () => void;
  onProcessComplete: () => void;
  onProcessError: () => void;
}

/** Hand the GPU atlas pages that are ALREADY decoded.
 *
 *  Phaser wraps each page in an `<img>`, and Chrome decodes an `<img>` lazily:
 *  the PNG inflate of a 4096-px lossless page happens inside `texImage2D`, on
 *  the main thread. Three pages froze Eric's laptop for 1.8 s on whichever
 *  scene first needed them (field reports, 2026-09-20/21). `createImageBitmap`
 *  decodes on a worker thread; the upload that is left measured 36 ms a page
 *  against 250 ms, with identical texels over a 1,521-point grid including
 *  1,399 semi-transparent samples. The options reproduce Phaser's unpack
 *  flags (flip Y, premultiply), which WebGL ignores for a bitmap.
 *
 *  WebGL only: the Canvas renderer DRAWS its sources, and would draw a
 *  flipped page upside down. Any refusal falls back to Phaser's own path. */
function decodeAtlasPagesOffThread(scene: Phaser.Scene): void {
  const webgl = "gl" in scene.game.renderer;
  const onAdd = (_key: string, _type: string, _loader: unknown, file: PageFile): void => {
    if (file.type !== "image" || file.multiFile?.key !== UI_ATLAS_KEY) return;
    const page = file.multiFile.files[0]?.data?.textures?.find(t => file.key.endsWith("_" + t.image));
    if (page?.derivedCards?.length) {
      const pairs = page.derivedCards;
      file.onProcess = () => {
        const source = file.xhrLoader?.response ?? file.data;
        if (!(source instanceof Blob || source instanceof HTMLImageElement)) {
          file.onProcessError();
          return;
        }
        file.state = FILE_PROCESSING;
        void decodeCards(source, pairs, webgl).then(image => {
          file.data = image;
          file.onProcessComplete();
        }, () => file.onProcessError());
      };
      return;
    }
    if (!webgl || typeof createImageBitmap !== "function") return;
    const viaImage = file.onProcess.bind(file);
    file.onProcess = () => {
      const blob = file.xhrLoader?.response;
      if (!(blob instanceof Blob)) return viaImage();
      file.state = FILE_PROCESSING;
      createImageBitmap(blob, { imageOrientation: "flipY", premultiplyAlpha: "premultiply" }).then(
        (bitmap) => {
          file.data = bitmap;
          file.onProcessComplete();
        },
        viaImage,
      );
    };
  };
  scene.load.on("addfile", onAdd);
  scene.load.once("complete", () => scene.load.off("addfile", onAdd));
}

/** A target rect (screen px, centre origin) the placement math resolves a spawn to. */
export interface PlacedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Measured content boxes, keyed by texture. Scanning a texture's alpha costs a
 *  canvas readback, so it happens once per texture per session. */
const MEASURED = new Map<string, ContentBox>();

/**
 * The opaque content box of a STANDALONE texture, measured from its own pixels.
 *
 * The manifest above carries hand-measured boxes for atlas chrome, and that is
 * fine there because the manifest and the art land in the same delivery. The
 * Track's mode buttons are different: they are dropped into `sprites/track3/`
 * and picked up by a glob with no manifest entry at all, so the only place
 * their content box can come from is the pixels.
 *
 * It has to come from somewhere, because they are NOT consistent. Eight buttons
 * share a 260x120 canvas and the painted plaque inside runs from 258x120 (hill)
 * down to 205x102 (tunnel) and 226x73 (night). Drawn at one fixed scale — which
 * is what the legend did — night came out barely three-fifths the height of
 * hill, and the row read as buttons of eight different sizes. Contain-fitting
 * the measured content into one slot makes them identical on screen, whatever
 * padding each file happens to carry, and keeps doing so when the art is
 * redelivered.
 *
 * Returns the full canvas when the texture is missing or unreadable, which is
 * the old behaviour and never worse than it.
 */
export function measureContentBox(scene: Phaser.Scene, key: string): ContentBox {
  const cached = MEASURED.get(key);
  if (cached) return cached;
  const full: ContentBox = [0, 0, 1, 1];
  if (!scene.textures.exists(key)) return full; // not resident: do not cache
  const src = scene.textures.get(key).getSourceImage() as CanvasImageSource & { width: number; height: number };
  const w = src.width | 0;
  const h = src.height | 0;
  if (w === 0 || h === 0) return full;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return full;
  ctx.drawImage(src, 0, 0);
  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, w, h).data;
  } catch {
    return full; // tainted canvas (a cross-origin texture) — not worth failing over
  }
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      // 40, matching the threshold the manifest's boxes were measured at: a
      // stray chroma-key pixel at alpha 1..33 must not inflate the box.
      if (data[(y * w + x) * 4 + 3]! <= 40) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  const box: ContentBox = x1 < 0 ? full : [x0 / w, y0 / h, (x1 + 1) / w, (y1 + 1) / h];
  MEASURED.set(key, box);
  return box;
}

/**
 * The sprite's opaque CONTENT box, in unscaled texture pixels — the rect Phaser
 * should hit-test against.
 *
 * Phaser's default input rect for an Image is its whole frame. These canvases
 * carry a lot of transparent padding (the instrument characters run to roughly
 * 2x their content box), and at the depth chrome sits, that padding sat over the
 * Workshop's sequencer grid and swallowed taps meant for the cells underneath.
 * `placeUiSprite` only ever contain-fits the CONTENT, so the content box is what
 * the player sees and therefore what they should be able to hit.
 *
 * Deliberately derived from the BASE state, matching `placeUiSprite`: the
 * hover/active variants draw larger within the shared canvas, and that pop is
 * feedback, not a bigger target.
 *
 * Coordinates are unscaled because Phaser applies the game object's own
 * scale/position transform to its hit area — so this needs no update on relayout.
 */
export function contentHitRect(def: UiSpriteDef, texW: number, texH: number): PlacedRect {
  const [x0, y0, x1, y1] = def.content;
  return {
    x: x0 * texW,
    y: y0 * texH,
    width: Math.max(1e-6, (x1 - x0) * texW),
    height: Math.max(1e-6, (y1 - y0) * texH),
  };
}

/** `contains` for the plain rect `contentHitRect` returns. Phaser accepts any
 *  shape plus a matching callback, which lets this module stay Phaser-free
 *  (`import type` only) instead of pulling in `Phaser.Geom.Rectangle`. */
export function hitRectContains(rect: PlacedRect, x: number, y: number): boolean {
  return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

/**
 * Scale + position `img` so its BASE content box lands on `target`.
 *
 * - `stretch` (panels): the content box maps to the full target rect on BOTH axes
 *   (non-uniform), so the plate fills its zone exactly — matching the legacy
 *   composited Yard/Track panels.
 * - otherwise (buttons/instruments): the content is scaled UNIFORMLY to "contain"
 *   within the target rect (fit the binding axis), preserving the art's shape, and
 *   centred on the target — so hover/active variants that draw larger pop past it.
 *
 * The image keeps its default 0.5 origin; we offset the whole canvas so the
 * content centre (not the canvas centre) sits at the target centre.
 */
export function placeUiSprite(
  img: Phaser.GameObjects.Image,
  def: UiSpriteDef,
  target: PlacedRect,
  canvasSize?: { readonly w: number; readonly h: number },
): void {
  const texW = canvasSize?.w ?? (img.width || 1);
  const texH = canvasSize?.h ?? (img.height || 1);
  const [x0, y0, x1, y1] = def.content;
  const contentW = Math.max(1e-6, (x1 - x0) * texW);
  const contentH = Math.max(1e-6, (y1 - y0) * texH);

  // Opaque-padded canvases draw only their content region; position/scale math
  // is unaffected (setCrop works in un-scaled texture coordinates).
  if (def.crop) img.setCrop(x0 * texW, y0 * texH, contentW, contentH);

  const sx = target.width / contentW;
  const sy = target.height / contentH;
  const scaleX = def.stretch ? sx : Math.min(sx, sy);
  const scaleY = def.stretch ? sy : scaleX;

  img.setScale(scaleX, scaleY);
  // Content centre within the canvas, as an offset from the canvas centre (px),
  // then scaled — subtract so the content centre lands on the target centre.
  const cxOff = ((x0 + x1) / 2 - 0.5) * texW * scaleX;
  const cyOff = ((y0 + y1) / 2 - 0.5) * texH * scaleY;
  img.setPosition(target.x - cxOff, target.y - cyOff);
}
