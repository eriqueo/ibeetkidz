// Track v3 — the side-scroller.
//
// Not a redraw of the oval: a different premise. Eric's mechanic ("hills slow
// the tempo, a bridge adds reverb, rain adds distortion, picked live like a
// Lemmings job and applied to the next bar") is a SEQUENCE, and a ring cannot
// show sequence — on an oval half the cars always travel the opposite way
// across the screen, and "next" has no direction.
//
// So the loop is unrolled into a line: one world laid out in bar order,
// scrolling right-to-left past a fixed playhead. The ground under bar b, the car
// for bar b and the terrain applied to bar b all travel together and reach the
// playhead at the same instant, so the next bar's terrain is drawn ON the
// approaching ground, visibly coming.
//
// ── TERRAIN IS GEOMETRY ────────────────────────────────────────────────────
// A hill really lifts the rails and the train really climbs it, nose-up on the
// way and nose-down off the back. A bridge is a real deck over a real gap. Rain
// is real weather in a moving shaft. All three read `../terrain-profile.ts`,
// which is the SINGLE source of truth for a terrain's shape: the greybox texture
// is generated from it, the train's height is it, and the train's tilt is it
// differentiated. Nothing here draws a silhouette of its own.
//
// ── SWAPPING THE ART ───────────────────────────────────────────────────────
// Drop a PNG into `src/assets/sprites/track3/` and it wins. That is the entire
// procedure: no manifest to edit, no code to touch. `DROPPED_ART` globs the
// folder at build time, `preload` loads every file it finds under the key
// `trk-<filename>`, and the greybox generator is told which keys it must NOT
// draw. A half-delivered batch runs fine — each slot falls back on its own.
//
// The one contract art must honour is the profile: a hill sprite has to match
// `liftSamples`, or the train will float above it or sink into it exactly the
// way the oval did. That is why the greybox mound is drawn FROM that function
// rather than eyeballed — the brief for the artist is a curve, not a vibe.

import Phaser from "phaser";
import { GAME_DESIGN_SIZE, MIN_TOUCH_PX } from "../game-dimensions.ts";
import { padImageHit } from "../tool-panels.ts";
import { gameConfig } from "../game-config.ts";
import { installSceneProjection } from "../rendering.ts";
import { EventBus } from "../EventBus.ts";
import {
  barAtPlayhead,
  bobOffset,
  parallaxOffset,
  playheadX,
  terrainSpanX,
  travelPx,
  wheelAngle,
  type ScrollView,
} from "../track-scroll.ts";
import {
  BRIDGE_GAP,
  HILL_PEAK,
  carPose,
  groundDrop,
  liftSamples,
  supportSpanAtBar,
  type TerrainSpan,
} from "../terrain-profile.ts";
import { colorFor } from "../livery-style.ts";
import { asLiveryCoat, setLiveryColor, setLiveryTexture, type LiveryCoat } from "../car-tint.ts";
import { attachUndoToast, type UndoToast } from "../undo-toast.ts";
import { UndoRedoKeys } from "../undo-redo-keys.ts";
import { UI_ATLAS_KEY, UI_SPRITES, TRACK_SPEED_WINDOW, loadUiSprites, measureContentBox, placeUiSprite } from "../ui-sprites.ts";
import {
  TRACK_JOB_BAR,
  TRACK_TOOLBAR_IDS,
  trackSpeedSlider,
  HEADER_PLATE_SLICE,
  type TrackJobId,
  type TrackToolbarId,
  type PlacedRect,
} from "../scene-layout.ts";
import {
  DESIGN_RECT,
  TRACK_V3_LAYER,
  TRACK_V3_MAP,
  parseTrackChrome,
  trackChromeRects,
  type TrackChromeRects,
} from "../track-chrome-layout.ts";
import type { TiledSpawn } from "../TiledParser.ts";
import type { ModeKind, TerrainKind } from "../../core/terrain.ts";
import { MAX_BPM, MIN_BPM, type CarType } from "../../core/types.ts";
import { bpmAtX, xForBpm, type SliderRail } from "../speed-slider.ts";
// The oval already owns this panel; the side-scroller mounts the SAME class
// rather than growing a second SEND flow.
import { SendSongPanel, type SendUiState } from "../send-panel.ts";
import { trackCarActionChoices, type TrackCarActionKind } from "../track-car-actions.ts";
import { openCarChooser } from "../car-chooser.ts";
import { CAR_BODY_RAIL_TOP, GROUND_RAIL_TOP, LOCO_RAIL_TOP, crewLayout } from "../track-car-art.ts";

/**
 * Real art, if any has been delivered. Vite resolves this at build time, so an
 * empty folder costs nothing and a dropped file needs no other edit anywhere.
 * `sky.png` → texture key `trk-sky`.
 */
const DROPPED_ART = import.meta.glob("../../assets/sprites/track3/*.png", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;

function artKeyOf(path: string): string {
  const file = path.split("/").pop() ?? "";
  return `trk-${file.replace(/\.png$/i, "")}`;
}

/** One car of the train, as the view needs it. Mirrors `core.CarIdentity` —
 *  the same numbers the Workshop LCD and the Yard sidings show. */
export interface V3Car {
  readonly id: string;
  /** The car's spoken name: "car 3". Stable across every view. */
  readonly number: number;
  readonly livery: number;
  readonly carType: CarType;
  readonly muted: boolean;
  /** The crew riding this car — UI_SPRITES keys, one character per instrument
   *  (same collapse rule the Workshop crew uses: all percussion = the frog).
   *  Drawn standing on the roof until AR-042's riding poses land. */
  readonly crew: readonly string[];
}

interface TrackChromeObject extends Phaser.GameObjects.GameObject {
  readonly alpha: number;
  input: Phaser.Types.Input.InteractiveObject | null;
  setAlpha(alpha: number): this;
  disableInteractive(): this;
}

/** Body art per car type. The art is drawn WITHOUT wheels so they can turn, and
 *  with its bottom edge on the railhead — so a body is placed by putting its
 *  origin at (0.5, 1) on the contact point and nothing has to be measured. */
const CAR_BODY_KEY: Readonly<Record<CarType, string>> = {
  boxcar: "trk-car-boxcar",
  tanker: "trk-car-tanker",
  hopper: "trk-car-hopper",
  flatcar: "trk-car-flatcar",
};

/** Show a body-shaped image without the rail strip its canvas carries. */
function cropBodyRail(img: Phaser.GameObjects.Image, carType: CarType): void {
  img.setCrop(0, 0, img.width, CAR_BODY_RAIL_TOP[carType]);
}

const TARP_COVER_KEY: Readonly<Record<CarType, string>> = {
  boxcar: "trk-tarp-cover-boxcar",
  tanker: "trk-tarp-cover-tanker",
  hopper: "trk-tarp-cover-hopper",
  flatcar: "trk-tarp-cover-flatcar",
};

// ── HOW A CAR SAYS WHICH CAR IT IS ─────────────────────────────────────────
// It used to say it with a 170 x 68 rounded slab of livery colour and a 44 px
// number stamped on the flank. That is 30 % of a 300 px car: it covered the
// door, the ironwork and the painted nameplate the art already carries, so the
// only thing you could see of a boxcar was the sticker on it.
//
// The channels are now the ones the ART already offers:
//
//   COLOUR  the WHOLE car wears its livery — the body's own silhouette drawn a
//           second time in that colour and composited back over itself. Shading,
//           not a repaint: every plank, rivet and shadow still reads underneath,
//           and not one pixel of new art is needed. `car-tint.ts` owns the
//           technique, so the Workshop's car and this one cannot drift apart.
//   NUMBER  small, on the blank nameplate all four bodies are drawn with.
/** The sounding car is lifted toward cream rather than ringed (`k.soundingLift`).
 *  Same technique, same silhouette, one more overlay — the era's own trick (a
 *  palette change), and it cannot cover the art the way a stroked outline
 *  around a plate did. */
/** The blank nameplate every body carries, measured off the delivered art: all
 *  four types put a ~104 x 45 panel a little over 100 px above the railhead. */
const NAMEPLATE = { cy: -108, fontPx: 30 } as const;

// ── THE TRAIN IS ONE TRAIN ──────────────────────────────────────────────────
// It was a repeating frieze: the world was laid out in bar order forever, so a
// one-bar song drew loco/wagon/loco/wagon edge to edge and the eye read a
// wallpaper pattern, not a vehicle. Now there is exactly ONE consist — a
// locomotive plus one car per car in the Yard — coupled bumper to bumper.
//
// The song's LOOP is no longer drawn by repeating the train. It is the playhead
// marker walking back along the consist, car by car, and snapping to the front
// when the song comes round. One train, one lap of the marker per cycle.
const LOCO_W = 380;
// The coupling gap (`k.coupling`), where the nose anchors as a fraction of the
// screen when the whole consist fits (`k.noseXFrac` — a long train anchors its
// nose there and lets its tail run off the left edge, which is what a long
// train should do), and the peak forward surge within each bar in px
// (`k.trainSurge` — net zero over the bar: the train pulls ahead on the
// downbeat and the camera eases back onto it, so there IS real motion against
// the ground without the train ever leaving the frame; any *persistent* drift
// would walk it off screen within a few bars) all live in game-config.json.

/** A terrain the transport has committed to, in absolute bars. */
export interface V3TerrainRide {
  readonly kind: TerrainKind;
  readonly startBar: number;
  readonly endBar: number;
}

const W: number = GAME_DESIGN_SIZE.width;
const H: number = GAME_DESIGN_SIZE.height;

/** The Track's tunables, held BY REFERENCE to the live config. `?tune` writes
 *  into that object in place and re-mounts the scene, so every `k.` read below
 *  sees the new value on the next `create()`. Measured-off-the-art numbers
 *  (nameplate, wheel arches, tunnel insets) stay as constants here: they
 *  describe the PNGs, not a choice. */
const k = gameConfig.track;

/** Beats to the bar. How much of each beat the Beat Lantern spends in its
 *  raised frame is `k.beatFlick` — short, so the flick reads as a hit rather
 *  than a wobble. */
const BEATS_PER_BAR = 4;
/** The square canvas AR-059's two lantern frames share. The gap it keeps above
 *  the tallest thing on the car (`k.lanternClearance`) makes the lamp read as
 *  hanging over the crew rather than resting on one. */
const LANTERN_CANVAS = 160;

/** Opaque parts of the 640px tunnel-mouth canvases that can conceal the cave ↔
 *  daylight handoff. These are measured local-x insets, not timing values. */
const TUNNEL_ENTRY_BACKDROP_INSET = 320;
const TUNNEL_ENTRY_GROUND_INSET = 560;
const TUNNEL_EXIT_SEAM_INSET = 80;
/** Rows of `tunnel-roof.png` used: the cap course + beam, and the hanging rock
 *  below the tall masonry band. Together with `tunnelTopY()` they keep the
 *  enclosure under the 640px mouth's mound (peak ≈ 490 above the rail) and the
 *  rock tips where they were (200 above the rail, clear of the crew). */
const TUNNEL_CAP = { sourceY: 20, height: 70 } as const;
const TUNNEL_ROCK = { sourceY: 340, height: 180 } as const;

// Horizon bands, back to front: the sky is pinned at 0; hills, trees, the top
// of the ground slab and the rail (where wheels touch on FLAT ground) are
// `k.hillsY` / `k.treesY` / `k.groundY` / `k.railY`.
const SKY_Y = 0;

// Contact shadows under the engine and cars (GAME_FEEL Law 2: nothing should
// float) are `k.contactShadows`. Off since 2026-10-05: in this side view the
// shadow lay on the ballast below the rail as a dark smear Eric called "a
// weird shadow", and with the ground now drawn from the rail down the wheels
// visibly stand on the rail, which is the contact Law 2 asks for. The shadow
// objects stay so it can return. The near fringe is `k.foreY` / `k.foreH`;
// the terrain caption sits at `k.terrainLabelY`, clear of the top plate (which
// hangs to y=370) so an approaching terrain's caption is never half-behind the
// nav bar; `k.rainTileScale` is how much larger than 1:1 the rain sheet draws.

/** Derived from the rail, so computed per read rather than frozen at import. */
const tunnelTopY = (): number => k.railY - TUNNEL_CAP.height - TUNNEL_ROCK.height - 200;
/** Lamps hang among the rock tips, above the tallest crew. */
const tunnelLampY = (): number => k.railY - 300;

/** Reference width every terrain texture is drawn at before being stretched to
 *  its span. Height is NEVER scaled — the profile is normalized across the span
 *  in x but absolute in y, so stretching horizontally keeps picture and physics
 *  in agreement. */
const TERRAIN_REF_W = 1280;

const DEPTH = {
  sky: 0,
  hills: 1,
  trees: 2,
  ground: 3,
  mound: 3.5, // a hill: the train stands ON it
  shadow: 5,
  train: 6,
  foreground: 7,
  // A bridge means there is no ground and no grass here, so both its void and
  // its structure draw IN FRONT of the near fringe — otherwise the fringe (a
  // full-width strip that cannot have a hole punched in it) covers the whole
  // thing, which is exactly how the first pass shipped an invisible bridge.
  gap: 7.05,
  bridgeWater: 7.06,
  bridgePier: 7.07,
  deck: 7.1,
  tunnelBack: 5.5,
  tunnelFront: 7.25,
  rain: 7.5,
  playhead: 8,
  hud: 10,
} as const;

const CAR_W = 300;
/** Where the axles sit in a car body, as a fraction of its width — measured off
 *  the arches the frame art is drawn with (centres at 24% and 76% of a 300 px
 *  canvas) rather than guessed. It was 0.28, which stood the wheels a little
 *  outside their own arches. */
const WHEEL_AT = 73 / CAR_W;
/** Distance between the axles, as a fraction of a bar, in a 640 px bar. */
const WHEELBASE_BARS = (CAR_W * WHEEL_AT * 2) / 640;
const WHEEL_R = 30;

/**
 * The locomotive's wheels, as offsets from its centre in its own 380 px art.
 *
 * The engine has been running on air since the side-scroller landed: `loco.png`
 * draws two frame arches — a big one under the cab, a small one behind the
 * cowcatcher — and the scene put nothing in either, while every wagon got two.
 * These are the arch centres measured off the file, so a driver and a pilot
 * wheel land in the holes the art already cut for them.
 */
const LOCO_WHEELS: readonly { dx: number; r: number }[] = [
  { dx: -112, r: 30 },
  { dx: 87, r: 19 },
];

export class TrackV3Scene extends Phaser.Scene {
  static readonly KEY = "TrackV3Scene";

  protected ready = false;

  private view: ScrollView = { width: W, playhead: 0.28, barWidth: 640 };
  private pos = 0; // song position in ABSOLUTE bars, fed from the transport
  private moving = false;
  private cars: V3Car[] = [];
  private undoToast?: UndoToast;
  /** Every geometry mode's committed span, keyed by kind — modes STACK, so a
   *  mound, a deck and a squall can all be in the world at once. The newest
   *  toggle is remembered for the caption and the debug probe. */
  private readonly rides = new Map<TerrainKind, V3TerrainRide>();
  private newestRide: V3TerrainRide | null = null;
  /** The tiny/giant switches' train size (1 = normal). */
  private trainScale = 1;
  private nightShade?: Phaser.GameObjects.Rectangle | undefined;
  private tunnelShade?: Phaser.GameObjects.Rectangle | undefined;
  private tunnelWall?: Phaser.GameObjects.TileSprite;
  /** Close ballast/masonry below the railhead. It replaces open-country grass
   *  while the train is inside, completing the tunnel as a single location. */
  private tunnelFloor?: Phaser.GameObjects.TileSprite;
  private tunnelRoof?: Phaser.GameObjects.TileSprite;
  private tunnelCap?: Phaser.GameObjects.TileSprite;
  private tunnelMouth?: Phaser.GameObjects.Image;
  private tunnelLamps: Phaser.GameObjects.Image[] = [];
  private tunnelOn = false;
  private tunnelPhase: "off" | "entering" | "inside" | "exiting" = "off";
  private tunnelPhaseDistance = 0;
  /** The two ordinary-object regions split by the moving portal. Keeping this
   *  as explicit scene state makes the spatial contract observable without a
   *  renderer-specific mask: enclosure and daylight always partition W. */
  private tunnelRegion = {
    portalX: W,
    backdropSeamX: W,
    groundSeamX: W,
    enclosureX: 0,
    enclosureWidth: 0,
    daylightX: 0,
    daylightWidth: W,
  };
  /** AR-053's painted night band, drawn OVER the day sky in the same rect. */
  private nightSky?: Phaser.GameObjects.TileSprite | undefined;

  private sky?: Phaser.GameObjects.TileSprite;
  private hills?: Phaser.GameObjects.TileSprite;
  private trees?: Phaser.GameObjects.TileSprite;
  private ground?: Phaser.GameObjects.TileSprite;
  private fore?: Phaser.GameObjects.TileSprite;

  private slots: SlotView[] = [];
  /** The locomotive is a container for the same reason a car is: its wheels
   *  have to tilt with it when it climbs, and a loose Image cannot carry them. */
  private locoRoot?: Phaser.GameObjects.Container;
  private locoWheels: Phaser.GameObjects.Image[] = [];
  private locoShadow?: Phaser.GameObjects.Image;
  private nowPost?: Phaser.GameObjects.Image;
  /** AR-059's Beat Lantern — the NOW marker, riding the sounding car's roof. */
  private beatLantern?: Phaser.GameObjects.Image;
  private smoke: Phaser.GameObjects.Image[] = [];
  private smokeDebt = 0;
  private smokeNext = 0;
  private mound?: Phaser.GameObjects.Image;
  private moundTail?: Phaser.GameObjects.Image;
  private bridgeDeck?: Phaser.GameObjects.TileSprite;
  private bridgeWater?: Phaser.GameObjects.TileSprite;
  private bridgePiers: Phaser.GameObjects.Image[] = [];
  private bridgeBankLeft?: Phaser.GameObjects.Image;
  private bridgeBankRight?: Phaser.GameObjects.Image;
  private gap?: Phaser.GameObjects.Rectangle;
  /** Rain is a fast-scrolling streak sheet clipped to its bar span, not a
   *  particle emitter. Deterministic, no RNG (`Math.random` is banned in src/
   *  and view jitter does not earn an RngPort), and one object instead of
   *  hundreds — for a shaft of rain seen for two bars the read is identical. */
  private rainSheet?: Phaser.GameObjects.TileSprite;
  private gloom?: Phaser.GameObjects.Image;
  /** The approaching storm cloud. Rain is the one terrain that is WEATHER
   *  rather than ground, so what you see coming is a cloud in the sky — not a
   *  wall of water standing on the track. */
  private cloud?: Phaser.GameObjects.Image;
  private splashes: Phaser.GameObjects.Image[] = [];
  private splashDebt = 0;
  private splashSeed = 0;
  private terrainLabel?: Phaser.GameObjects.Text;
  private lastPos = 0;
  private speedBars = 0; // bars per second, smoothed
  private lastAt = -1;
  /** Declared Track files that failed and have no generated replacement.
   *  `create` refuses to draw them, because Phaser otherwise substitutes its
   *  neon `__MISSING` texture and turns one broken request into a corrupt scene. */
  private readonly unrecoveredArtLoads = new Set<string>();

  preload(): void {
    this.unrecoveredArtLoads.clear();
    // The same packed chrome atlas every other view uses, so this scene's nav
    // and transport are the SAME buttons as the Workshop, Yard and oval Track —
    // not a second set that drifts. Idempotent; the atlas is already resident
    // whenever the kid arrives from another view.
    loadUiSprites(this);
    // Where the chrome stands: `assets/maps/track-v3.json`, positions only.
    // Held by reference so the dev editor's drags land in these objects.
    this.chromeSpawns = parseTrackChrome();
    // Delivered art first, so the generator below knows what to skip.
    const delivered = new Set<string>();
    for (const [path, url] of Object.entries(DROPPED_ART)) {
      const key = artKeyOf(path);
      delivered.add(key);
      if (!this.textures.exists(key)) this.load.image(key, url);
    }
    makeGreyboxTextures(this, delivered);

    // `delivered` means Vite declared a URL, not that the browser fetched it.
    // If that request fails, restore the existing per-slot greybox while the
    // loader is still running. Slots without a generator fail at the scene
    // boundary below instead of being silently replaced by Phaser's marker.
    const recoverFailedTrackArt = (file: Phaser.Loader.File): void => {
      const key = String(file.key);
      if (!delivered.delete(key)) return;
      makeGreyboxTextures(this, delivered);
      if (!this.textures.exists(key)) this.unrecoveredArtLoads.add(key);
    };
    this.load.on(Phaser.Loader.Events.FILE_LOAD_ERROR, recoverFailedTrackArt);
    this.load.once(Phaser.Loader.Events.COMPLETE, () => {
      this.load.off(Phaser.Loader.Events.FILE_LOAD_ERROR, recoverFailedTrackArt);
    });
  }

  create(): void {
    if (this.unrecoveredArtLoads.size > 0) {
      const keys = [...this.unrecoveredArtLoads].sort().join(", ");
      throw new Error(`TRACK_ART_LOAD_FAILED: ${keys}`);
    }

    this.cameras.main.setBackgroundColor("#87ceeb");

    this.sky = this.add
      .tileSprite(0, SKY_Y, W, k.hillsY, "trk-sky")
      .setOrigin(0, 0)
      .setDepth(DEPTH.sky);
    this.hills = this.add
      .tileSprite(0, k.hillsY, W, k.treesY - k.hillsY + 40, "trk-hills")
      .setOrigin(0, 0)
      .setDepth(DEPTH.hills);
    this.trees = this.add
      .tileSprite(0, k.treesY, W, k.groundY - k.treesY + 40, "trk-trees")
      .setOrigin(0, 0)
      .setDepth(DEPTH.trees);
    // From the rail down: the art's top rows are a flat dark band that read
    // as a road under the train (see `GROUND_RAIL_TOP`). The trees layer
    // already runs 40 px past k.groundY, so it fills the strip above the rail.
    this.ground = this.add
      .tileSprite(0, k.groundY + GROUND_RAIL_TOP, W, H - k.groundY - GROUND_RAIL_TOP, "trk-ground")
      .setOrigin(0, 0)
      .setDepth(DEPTH.ground);
    this.ground.tilePositionY = GROUND_RAIL_TOP;
    // Law 3: the actor must be able to pass BEHIND something, or the scene is a
    // decal on a photograph. A strip, not a slab — a slab hides the rails.
    this.fore = this.add
      .tileSprite(0, k.foreY, W, k.foreH, "trk-fringe")
      .setOrigin(0, 0)
      .setDepth(DEPTH.foreground);

    // ── terrain bodies, all hidden until a ride commits one ─────────────────
    this.gap = this.add
      .rectangle(0, k.groundY, 0, BRIDGE_GAP, 0x1d2b3a, 1)
      .setOrigin(0, 0)
      .setDepth(DEPTH.gap)
      .setVisible(false);
    this.mound = this.add
      // Anchored to the RAILHEAD, not the ground line. The profile measures lift
      // from where the wheels touch, so a mound based 30 px lower puts its crest
      // 30 px above the car that is supposed to be standing on it.
      .image(0, k.railY, "trk-mound")
      .setOrigin(0, 1)
      .setDepth(DEPTH.mound)
      .setVisible(false);
    this.moundTail = this.add
      .image(0, k.railY, "trk-mound")
      .setOrigin(0, 1)
      .setDepth(DEPTH.mound)
      .setVisible(false);
    this.bridgeWater = this.add
      .tileSprite(0, k.railY + 170, 10, 150, "trk-bridge-water")
      .setOrigin(0, 0)
      .setDepth(DEPTH.bridgeWater)
      .setVisible(false);
    this.bridgeDeck = this.add
      .tileSprite(0, k.railY, 10, 170, "trk-bridge-deck-tile")
      .setOrigin(0, 0)
      .setDepth(DEPTH.deck)
      .setVisible(false);
    for (let i = 0; i < 14; i++) {
      this.bridgePiers.push(
        this.add
          .image(0, k.railY + 24, "trk-bridge-pier")
          .setOrigin(0.5, 0)
          .setDepth(DEPTH.bridgePier)
          .setVisible(false),
      );
    }
    this.bridgeBankLeft = this.add
      .image(0, k.railY, "trk-bridge-far-bank-left")
      .setOrigin(1, 0)
      .setDepth(DEPTH.deck)
      .setVisible(false);
    this.bridgeBankRight = this.add
      .image(0, k.railY, "trk-bridge-far-bank-right")
      .setOrigin(0, 0)
      .setDepth(DEPTH.deck)
      .setVisible(false);
    // A soft-edged, top-weighted wash — NOT a flat rectangle. A hard vertical
    // edge is the single thing that made the first pass read as "a grey box
    // over the scene" instead of as weather.
    this.gloom = this.add
      .image(0, 0, "trk-gloom")
      .setOrigin(0, 0)
      .setDepth(DEPTH.rain - 0.1)
      .setVisible(false);
    this.cloud = this.add
      .image(0, 250, "trk-raincloud")
      .setOrigin(0.5, 0.5)
      .setDepth(DEPTH.rain - 0.2)
      .setVisible(false);

    for (let i = 0; i < 18; i++) {
      this.splashes.push(
        this.add
          .image(0, 0, "trk-splash")
          .setOrigin(0.5, 1)
          .setDepth(DEPTH.rain + 0.1)
          .setVisible(false),
      );
    }
    this.rainSheet = this.add
      .tileSprite(0, 0, 10, H, "trk-rain")
      .setOrigin(0, 0)
      .setDepth(DEPTH.rain)
      .setAlpha(0.6)
      .setVisible(false);
    // The sheet is 128 px drawn across a 1440 px scene: at 1:1 each streak is a
    // few pixels and the whole thing reads as film grain. Scaled up, the
    // streaks are actual streaks.
    this.rainSheet.setTileScale(k.rainTileScale, k.rainTileScale);

    this.terrainLabel = this.add
      .text(0, k.terrainLabelY, "", {
        fontFamily: "'Press Start 2P', monospace",
        color: "#ffe9b0",
        stroke: "#1a1526",
        strokeThickness: 6,
      })
      .setOrigin(0.5, 0)
      .setFontSize(34)
      .setDepth(DEPTH.playhead)
      .setVisible(false);

    // The playhead WALKS THE TRAIN. With one fixed consist a trackside post at
    // a fixed x would point at the same car forever, so the marker now travels
    // car by car and snaps to the front when the song comes round — that
    // journey IS the loop, drawn as motion instead of as repetition.
    // BEHIND the train, not in front of it: planted at the sounding car's
    // centre, the post's sign clears the car roof while its shaft is occluded
    // by the body — so it reads as a signal standing behind the train rather
    // than as a sticker across the car's number.
    // AR-059's Beat Lantern retires the post where the art exists: a signal
    // lamp riding ON the sounding car's roof, flicking high on every beat, so a
    // non-reader sees which car is playing AND hears the beat in the same
    // object. The post stays as the fallback for a cold drop folder.
    if (this.textures.exists("trk-beat-lantern-low")) {
      this.beatLantern = this.add
        .image(0, 0, "trk-beat-lantern-low")
        // Both frames share one 160px canvas and the rise is drawn INSIDE it,
        // so anchoring the canvas bottom is what makes the flick a flick rather
        // than a jump: the anchor never moves, only the art within it.
        .setOrigin(0.5, 1)
        .setDepth(DEPTH.train + 0.1)
        .setVisible(false);
    } else {
      this.nowPost = this.add
        .image(0, k.railY + 16, "trk-now-post")
        .setOrigin(0.5, 1)
        .setDepth(DEPTH.train - 0.2)
        .setVisible(false);
    }

    for (let i = 0; i < 14; i++) {
      this.smoke.push(
        this.add
          .image(0, 0, "trk-smoke")
          .setOrigin(0.5)
          .setDepth(DEPTH.train - 0.1)
          .setVisible(false),
      );
    }

    // The engine, with wheels in the arches its own art draws for them.
    const locoBody = this.add.image(0, 0, "trk-loco").setOrigin(0.5, 1);
    // Its own strip of rail, like the cars' (see `cropBodyRail`).
    locoBody.setCrop(0, 0, locoBody.width, LOCO_RAIL_TOP);
    this.locoWheels = LOCO_WHEELS.map((w) =>
      this.add.image(w.dx, -w.r, "trk-wheel").setDisplaySize(w.r * 2, w.r * 2),
    );
    this.locoRoot = this.add
      .container(0, k.railY, [locoBody, ...this.locoWheels])
      .setDepth(DEPTH.train)
      .setVisible(false);
    this.locoShadow = this.add
      .image(0, 0, "trk-shadow")
      .setOrigin(0.5, 0.5)
      .setDepth(DEPTH.shadow)
      .setVisible(false);

    // AR-053's painted night band: moon, stars and cloud, tiling on the same
    // rect and the same slow parallax as the day sky it covers. It replaces the
    // sky HALF of the night treatment only — the wash below still has to darken
    // the ground, hills and train, which no sky texture can do.
    if (this.textures.exists("trk-sky-night")) {
      this.nightSky = this.add
        .tileSprite(0, SKY_Y, W, k.hillsY, "trk-sky-night")
        .setOrigin(0, 0)
        .setDepth(DEPTH.sky + 0.5)
        .setVisible(false);
    }

    // NIGHT remains a land wash. TUNNEL is a layered moving place: a back wall
    // behind the consist, a near roof/portal that can occlude it, and lamps
    // whose beat frame travels with the masonry.
    this.nightShade = this.add
      // With the painted sky mounted the wash starts BELOW it and covers only
      // the land: washing over the night band as well would put a blue film
      // over the moon and stars, which is the flat-rectangle look the painted
      // sky was drawn to replace.
      .rectangle(0, this.nightSky ? k.hillsY : 0, W, this.nightSky ? H - k.hillsY : H, 0x141c4a, 0.45)
      .setOrigin(0)
      .setDepth(DEPTH.hud - 1)
      .setVisible(false);
    this.tunnelShade = this.add
      .rectangle(0, k.railY, W, H - k.railY, 0x08060f, 0.3)
      .setOrigin(0)
      .setDepth(DEPTH.tunnelBack)
      .setVisible(false);
    // The enclosure is built to the PORTAL's scale. The wall and roof art are
    // 720 and 520 px tall, but the mouth's mound peaks ~490 px above the rail:
    // mounted at full height they stood 230 px clear of the hill they are
    // supposed to be inside, as a stone tower beside the entrance. So the wall
    // shows its lower courses only (bottom-aligned to the rail), and the roof
    // is its cap course plus its hanging rock, without the tall masonry band
    // between them.
    this.tunnelWall = this.add
      .tileSprite(0, tunnelTopY(), W, k.railY - tunnelTopY(), "trk-tunnel-wall")
      .setOrigin(0, 0)
      .setDepth(DEPTH.tunnelBack)
      .setVisible(false);
    this.tunnelWall.tilePositionY = 720 - (k.railY - tunnelTopY());
    this.tunnelFloor = this.add
      // Starts under the existing rail/ballast crown. It is behind the train
      // but in front of the day ground, so a tunnel is one dark railway room
      // instead of a stone wall hovering above a bright grass strip.
      .tileSprite(0, k.railY + 24, W, H - (k.railY + 24), "trk-tunnel-floor")
      .setOrigin(0, 0)
      .setDepth(DEPTH.tunnelBack + 0.05)
      .setVisible(false);
    this.tunnelCap = this.add
      .tileSprite(0, tunnelTopY(), W, TUNNEL_CAP.height, "trk-tunnel-roof")
      .setOrigin(0, 0)
      .setDepth(DEPTH.tunnelFront)
      .setVisible(false);
    this.tunnelCap.tilePositionY = TUNNEL_CAP.sourceY;
    this.tunnelRoof = this.add
      .tileSprite(0, tunnelTopY() + TUNNEL_CAP.height, W, TUNNEL_ROCK.height, "trk-tunnel-roof")
      .setOrigin(0, 0)
      .setDepth(DEPTH.tunnelFront)
      .setVisible(false);
    this.tunnelRoof.tilePositionY = TUNNEL_ROCK.sourceY;
    this.tunnelMouth = this.add
      .image(W, k.railY, "trk-tunnel-mouth-left")
      .setOrigin(0, 1)
      .setDepth(DEPTH.tunnelFront)
      .setVisible(false);
    for (let i = 0; i < 7; i++) {
      this.tunnelLamps.push(
        this.add
          .image(0, tunnelLampY(), "trk-tunnel-lamp-0")
          .setOrigin(0.5)
          // In FRONT of the hanging rock: behind it, the rock covered the top
          // half of every lamp and the remainder read as a broken dial.
          .setDepth(DEPTH.tunnelFront + 0.01)
          .setVisible(false),
      );
    }

    this.buildChrome();
    this.rebuildSlots();
    // CLEAR empties the whole train, so this view must be able to show the
    // "put it back" chip the Workshop and Yard already carry.
    this.undoToast = attachUndoToast(this);
    // The SEND result panel. Built here (not on first use) so it is already
    // laid out when React pushes the first state mid-render.
    this.sendPanel = new SendSongPanel(this);
    this.sendPanel.setUiState(this.sendState);
    this.sendPanel.layout(this.scale.gameSize.width, this.scale.gameSize.height);
    // Dev-only seam for the scene editor (`?edit`). `editorHandle` is typed
    // `unknown`, so this scene still imports nothing from `src/editor/` — the
    // dependency arrow points one way only, and the whole branch is
    // compile-time dead in a production build. This scene lays out in a fixed
    // design space, so its "background" is that space and a drag re-places
    // the controls by rebuilding them from the mutated spawns.
    if (import.meta.env.DEV) {
      this.editorHandle = {
        mapName: TRACK_V3_MAP,
        layerName: TRACK_V3_LAYER,
        spawns: this.chromeSpawns,
        relayout: () => this.rebuildChrome(),
        backgroundRect: () => ({ ...DESIGN_RECT }),
        cameraSize: () => ({ width: W, height: H }),
      };
    }
    this.ready = true;
    installSceneProjection(this);
    EventBus.emit("current-scene-ready", this);
  }

  /** The chrome's spawns (live: `?edit` writes into these objects), the rects
   *  last derived from them, and everything built from those rects — kept so
   *  `rebuildChrome` can take it all down again. */
  private chromeSpawns: TiledSpawn[] = [];
  private chromeRects!: TrackChromeRects;
  /** Dev-only editor attachment point. Typed `unknown` on purpose: the game
   *  must never import from `src/editor/`. The editor casts this to its own
   *  interface (`scene-handle.ts`). */
  editorHandle?: unknown;
  private chromeObjects: Phaser.GameObjects.GameObject[] = [];
  /** Listeners the chrome hung on scene-level emitters (`this.input`), which
   *  destroying a game object does not remove. */
  private chromeTeardown: (() => void)[] = [];

  /**
   * Both decks and their edge keys, from the map. Each deck is captured right
   * after it is built so the hide/show toggle knows exactly which objects are
   * its deck; the edge keys are built after, and therefore outside, both.
   */
  private buildChrome(): void {
    this.chromeRects = trackChromeRects(this.chromeSpawns);
    const c = this.chromeRects;
    const start = this.children.list.length;
    this.buildTopBar(c);
    this.registerToolbarObjects("header", start);
    // RIDE/STOP stays when the header is hidden (card C6: STOP always in
    // reach). Hiding the header is for watching the ride, and a ride must
    // always be stoppable.
    const keep = new Set<Phaser.GameObjects.GameObject>([...this.rideKey, ...this.stopKey]);
    this.toolbarObjects.header = this.toolbarObjects.header.filter((o) => !keep.has(o));
    const jobsStart = this.children.list.length;
    this.buildLegend(c);
    this.registerToolbarObjects("jobs", jobsStart);
    for (const toolbar of TRACK_TOOLBAR_IDS) this.buildToolbarToggle(toolbar, c.toggles[toolbar]);
    // UNDO and REDO, outside both decks for the same reason as RIDE/STOP.
    this.undoRedo = new UndoRedoKeys(this, DEPTH.hud + 1);
    this.undoRedo.place(c.undoRedo);
    const keys = this.undoRedo;
    this.chromeTeardown.push(() => keys.destroy());
    this.chromeObjects = this.children.list.slice(start);
  }

  private undoRedo?: UndoRedoKeys;

  /** The UNDO/REDO keys' state, for the e2e bridge. */
  get historyKeys(): { canUndo: boolean; canRedo: boolean } | null {
    return this.undoRedo?.state ?? null;
  }

  /**
   * Tear the chrome down and build it again from the (mutated) spawns, then
   * put every piece of control state back: which RIDE/STOP face shows, which
   * switches are latched or pending, which decks are hidden, where the speed
   * handle sits. Dev-only in practice — it is what a drag in `?edit` calls —
   * but it must be complete, because the editor is looking at the real thing.
   */
  private rebuildChrome(): void {
    for (const off of this.chromeTeardown) off();
    this.chromeTeardown = [];
    for (const object of this.chromeObjects) object.destroy();
    this.chromeObjects = [];
    this.modeBtns = {};
    this.backwardsLatch = () => {};
    this.rideKey = [];
    this.stopKey = [];
    this.speedHandle = undefined;
    this.speedRail = undefined;
    this.speedDragging = false;
    this.tempoText = undefined;
    this.toolbarToggleText = {};
    this.buildChrome();
    this.showRideOrStop();
    this.setModeLatched(this.latchedModeKinds);
    this.setModePending(this.pendingModeKinds);
    for (const toolbar of TRACK_TOOLBAR_IDS) this.setToolbarVisible(toolbar, this.toolbarVisible[toolbar]);
    this.setTempo(this.committedTempo);
  }

  /**
   * The two control decks — the SAME plates, at the SAME size, as every other
   * view.
   *
   * What was here: a full-width `0x1a1526` rectangle at 72 % alpha with three
   * keycaps floating on it, and a second plaque lying in the grass. Next to the
   * Workshop's brass-and-wood header it read as debug chrome, and it is the
   * complaint Eric has now filed twice. The buttons themselves were never the
   * problem — they are the identical atlas frames the Workshop uses.
   *
   * So the Track stops inventing chrome. `panel-header-v2` and
   * `panel-transport-v2` are the plates the Workshop's Tiled map mounts, both
   * views lay out in the same fixed 2560x1440 space, and the rects below are
   * that map's rects (`assets/maps/workshop.json`) fitted to this view's
   * intentional row grids. Same art, same proportions, same docking — the top
   * plate hangs off the top edge and the bottom one off the bottom edge, which
   * is what makes a bar read as the frame of the game instead of as an object
   * lying on the field.
   */
  private buildTopBar(c: TrackChromeRects): void {
    // Overhangs the screen edge on purpose. A plate with sky visible all round
    // it is an object floating in the world; a plate running off the top of the
    // frame is the frame — that is the whole difference Eric is pointing at
    // when he says the bars are "superimposed" rather than "natively embedded".
    //
    // TWO ROWS, for the reason `buildLegend` gives about its own plate: the
    // side-scroller had to grow a real transport deck to stop being a
    // feature-loss against the oval (tempo and SEND lived only on the oval),
    // and squeezing the controls into one row would
    // give each the ~200 px slot that made the job-bar pictures unreadable.
    //
    // Since 2026-10-05 it is ONE row again, but of four bigger controls rather
    // than nine small ones — see `scene-layout.ts` for Eric's grouping.
    this.slicedPlate("panel-header-v2", c.plate);

    // Authored in `track-v3.json` against the plate's MEASURED parchment
    // field; `tests/unit/track-header-layout.test.ts` lints that they stay on it.
    const s = c.slots;
    this.placeButton("btn-nav-map", s.map,
      () => void EventBus.emit("track-nav", "map"), "MAP");
    // RIDE and STOP share one place: the key shows what pressing it will do.
    // Both are built and `setMoving` shows one; an invisible object takes no
    // input in Phaser, so the hidden face can never be pressed by mistake.
    this.rideKey = this.placeButton("btn-track-ride", s.ride,
      () => void EventBus.emit("transport-play", "ride"), "RIDE");
    this.stopKey = this.placeButton("btn-transport-stop", s.ride,
      () => void EventBus.emit("transport-stop"), "STOP");
    this.showRideOrStop();
    // CLEAR (empty the whole train) is not on the header since 2026-10-05:
    // Eric's grouping named MAP, RIDE/STOP, the slider and SEND. Where it
    // goes instead is an open question to him; `track-clear-train` and its
    // undo are untouched.
    //
    // Render the song to a WAV and offer share/save. Bookending MAP: both are
    // wide painted plaques and both are ways OUT of this view. The oval has
    // had SEND since AR-020; without it the side-scroller could not have
    // become the default without losing the one feature that gets a song off
    // the device.
    this.placeButton("btn-send-song", s.send,
      () => void EventBus.emit("track-send"), "SEND");

    this.buildTransportRow(s.speed);
  }

  /** The two faces of the RIDE/STOP key (see `buildTopBar`). */
  private rideKey: readonly Phaser.GameObjects.GameObject[] = [];
  private stopKey: readonly Phaser.GameObjects.GameObject[] = [];

  private showRideOrStop(): void {
    const setShown = (objects: readonly Phaser.GameObjects.GameObject[], shown: boolean): void => {
      for (const o of objects) (o as unknown as Phaser.GameObjects.Components.Visible).setVisible(shown);
    };
    setShown(this.rideKey, !this.moving);
    setShown(this.stopKey, this.moving);
  }

  /**
   * `panel-header-v2` at any width without stretching its pixel art: both
   * ends at one uniform scale (set by the height), and the middle repeated
   * between them, cut where `HEADER_PLATE_SLICE` says the rivet row continues.
   * Nothing at all if the atlas is still in flight (see `plate`).
   */
  private slicedPlate(sprite: string, rect: PlacedRect): void {
    const def = UI_SPRITES[sprite];
    if (!def || !this.textures.exists(UI_ATLAS_KEY)) return;
    const s = rect.height / HEADER_PLATE_SLICE.texH;
    const texW = HEADER_PLATE_SLICE.texW;
    const texH = HEADER_PLATE_SLICE.texH;
    const leftX = HEADER_PLATE_SLICE.left * texW;
    const rightX = HEADER_PLATE_SLICE.right * texW;
    const top = rect.y - rect.height / 2;
    const left = rect.x - rect.width / 2;
    const right = rect.x + rect.width / 2;
    // One piece: a crop of the frame from native x `from` for `width` native
    // px, with that crop's left edge drawn at screen x `at`, `sx` wide per px.
    const piece = (from: number, width: number, at: number, sx: number): void => {
      this.add
        .image(at - from * sx, top, UI_ATLAS_KEY, def.base)
        .setOrigin(0, 0)
        .setScale(sx, s)
        .setCrop(from, 0, width, texH)
        .setDepth(DEPTH.hud);
    };
    piece(0, leftX, left, s);
    piece(rightX, texW - rightX, right - (texW - rightX) * s, s);
    // The middle as WHOLE repeats only, eased to fit: a repeat cut short
    // breaks the rivet row against the right-hand end. `TRACK_HEADER` sizes
    // the plate to exactly two, so the easing is 1 there.
    const middleStart = left + leftX * s;
    const middleW = right - (texW - rightX) * s - middleStart;
    const repeats = Math.max(1, Math.round(middleW / ((rightX - leftX) * s)));
    const sx = middleW / (repeats * (rightX - leftX));
    for (let i = 0; i < repeats; i++) {
      piece(leftX, rightX - leftX, middleStart + i * (rightX - leftX) * sx, sx);
    }
  }

  /**
   * Row 2 of the header: how fast the train goes. The SPEED readout (AR-069's
   * `track-speed-readout`) and one slider across the rest of the row.
   *
   * It was SLOW · readout · FAST · TARP. Eric (2026-10-05) asked for one
   * slider in place of the three speed controls, and called the TARP key
   * "kinda pointless": tapping a car already offers TARP CAR / UNCOVER, so the
   * key only armed a second route to the same choice.
   */
  private buildTransportRow(cell: PlacedRect): void {
    const { readout, rail, hit } = trackSpeedSlider(cell);
    this.placeSpeedReadout(readout);
    this.placeSpeedSlider(rail, hit);
  }

  /** Where the speed handle is, and whether a finger is on it. React writes
   *  the committed speed through `setTempo`; a drag never fights it. */
  private speedRail: SliderRail | undefined;
  private speedHandle: Phaser.GameObjects.Image | undefined;
  private speedDragging = false;
  private committedTempo = 120;

  /**
   * The rail and its brass handle.
   *
   * The handle is AR-016's `fader-handle` — the Workshop editor's LEVEL fader
   * cap — turned upright, which is lossless for pixel art. The rail is DRAWN:
   * the editor's fader slot is baked into its panel art, so there is no rail
   * sprite to borrow. That is an interim, filed as AR-077.
   *
   * The speed is committed once, on release. A tempo change while riding
   * reschedules the song (~55 ms each, `design/IMPROVEMENT_ROADMAP.md`), so a
   * drag that committed on every step would stutter the music it is setting;
   * it also keeps a whole drag to ONE undo step. While dragging, only the
   * readout and the handle move.
   */
  private placeSpeedSlider(rail: SliderRail, hitRect: PlacedRect): void {
    this.speedRail = rail;
    const groove = this.add.graphics().setDepth(DEPTH.hud + 1);
    const length = rail.x1 - rail.x0;
    // A recessed brass slot in the house palette: brass lip, dark well, and a
    // tick under every 20 bpm so the travel reads as a scale, not a bar.
    groove.fillStyle(0x1a1526, 1).fillRect(rail.x0 - 18, rail.y - 17, length + 36, 34);
    groove.fillStyle(0xb8862b, 1).fillRect(rail.x0 - 15, rail.y - 14, length + 30, 28);
    groove.fillStyle(0x2a1d24, 1).fillRect(rail.x0 - 9, rail.y - 8, length + 18, 16);
    groove.fillStyle(0x4a3326, 1).fillRect(rail.x0 - 9, rail.y + 5, length + 18, 3);
    for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += 20) {
      const x = Math.round(xForBpm(bpm, rail));
      groove.fillStyle(0x4a2f1c, 1).fillRect(x - 2, rail.y + 24, 4, 14);
    }

    const def = UI_SPRITES["fader-handle"];
    if (def && this.textures.exists(UI_ATLAS_KEY) && this.textures.get(UI_ATLAS_KEY).has(def.base)) {
      const handle = this.add
        .image(xForBpm(this.committedTempo, rail), rail.y, UI_ATLAS_KEY, def.base)
        .setName("track-control:speed-handle")
        .setAngle(90)
        .setDepth(DEPTH.hud + 2);
      // Size the PAINTED cap, not its 512 canvas: 84 px across the rail, small
      // enough to leave the short rail visible on both sides; the art's own
      // aspect sets its width.
      const [cx0, , cx1] = def.content;
      handle.setScale(84 / ((cx1 - cx0) * handle.width));
      const [, cy0, , cy1] = def.content;
      handle.setOrigin(0.5, (cy0 + cy1) / 2);
      this.speedHandle = handle;
    }

    const hit = this.add
      .rectangle(hitRect.x, hitRect.y, hitRect.width, hitRect.height, 0x000000, 0)
      .setName("track-control:speed")
      .setDepth(DEPTH.hud + 3)
      .setInteractive({ useHandCursor: true });
    let pending = this.committedTempo;
    const show = (bpm: number): void => {
      this.speedHandle?.setX(xForBpm(bpm, rail));
      this.tempoText?.setText(String(Math.round(bpm)));
    };
    // `pointer.x` is in DRAWING-BUFFER pixels: `installSceneProjection` zooms
    // the camera to fit the 2560-wide design onto the canvas. The rail is in
    // design pixels, so every reading goes through the camera.
    const designX = (p: Phaser.Input.Pointer): number =>
      this.cameras.main.getWorldPoint(p.x, p.y).x;
    hit.on("pointerdown", (p: Phaser.Input.Pointer) => {
      this.speedDragging = true;
      pending = bpmAtX(designX(p), rail);
      show(pending);
    });
    const move = (p: Phaser.Input.Pointer): void => {
      if (!this.speedDragging) return;
      pending = bpmAtX(designX(p), rail);
      show(pending);
    };
    const release = (): void => {
      if (!this.speedDragging) return;
      this.speedDragging = false;
      if (pending !== this.committedTempo) EventBus.emit("tempo-set", pending);
    };
    this.input.on("pointermove", move);
    this.input.on("pointerup", release);
    this.input.on("pointerupoutside", release);
    const unhook = (): void => {
      this.input.off("pointermove", move);
      this.input.off("pointerup", release);
      this.input.off("pointerupoutside", release);
      this.speedDragging = false;
    };
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, unhook);
    // A rebuilt slider must not leave the old one's listeners moving a
    // destroyed handle — destroying the hit rect does not touch `this.input`.
    this.chromeTeardown.push(unhook);
  }

  /** Keep the live label/value inside the accepted source's empty display. */
  private placeSpeedReadout(rect: PlacedRect): void {
    const def = UI_SPRITES["track-speed-readout"];
    const hasArt = Boolean(
      def && this.textures.exists(UI_ATLAS_KEY) && this.textures.get(UI_ATLAS_KEY).has(def.base),
    );
    let cx = rect.x;
    let labelY = rect.y - 20;
    let valueY = rect.y + 14;
    let labelSize = 16;
    let valueSize = 28;
    if (def && hasArt) {
      const face = this.add
        .image(0, 0, UI_ATLAS_KEY, def.base)
        .setOrigin(0.5)
        .setDepth(DEPTH.hud + 1);
      placeUiSprite(face, def, rect);
      const left = face.x - (face.width * face.scaleX) / 2;
      const top = face.y - (face.height * face.scaleY) / 2;
      // Normalized source coordinates remain valid after lossless atlas trim.
      const window = {
        x: face.width * TRACK_SPEED_WINDOW.x,
        y: face.height * TRACK_SPEED_WINDOW.y,
        width: face.width * TRACK_SPEED_WINDOW.width,
        height: face.height * TRACK_SPEED_WINDOW.height,
      };
      cx = left + (window.x + window.width / 2) * face.scaleX;
      labelY = top + (window.y + window.height * 0.28) * face.scaleY;
      valueY = top + (window.y + window.height * 0.72) * face.scaleY;
      labelSize = Math.max(10, Math.round(window.height * face.scaleY * 0.24));
      valueSize = Math.max(18, Math.round(window.height * face.scaleY * 0.48));
    }
    this.add
      .text(cx, labelY, "SPEED", {
        fontFamily: "'Press Start 2P', monospace",
        color: hasArt ? "#ffe9b0" : "#7a5433",
      })
      .setOrigin(0.5)
      .setFontSize(labelSize)
      .setDepth(DEPTH.hud + 2);
    this.tempoText = this.add
      .text(cx, valueY, String(Math.round(this.committedTempo)), {
        fontFamily: "'Press Start 2P', monospace",
        color: hasArt ? "#ffd166" : "#4a2f1c",
      })
      .setOrigin(0.5)
      .setFontSize(valueSize)
      .setDepth(DEPTH.hud + 2);
  }

  /** Capture one deck immediately after it is built. The stored alpha keeps
   *  transient glows and hidden faces hidden when the deck is restored. */
  private registerToolbarObjects(toolbar: TrackToolbarId, start: number): void {
    const objects = this.children.list.slice(start) as TrackChromeObject[];
    this.toolbarObjects[toolbar] = objects;
    this.toolbarAlpha[toolbar] = new Map(objects.map((object) => [object, object.alpha]));
  }

  /** Each deck's edge key is deliberately built after (and therefore outside)
   *  its hideable group. Either toolbar can always be brought back alone. */
  private buildToolbarToggle(toolbar: TrackToolbarId, rect: PlacedRect): void {
    const def = UI_SPRITES["pad-key"];
    const name = `track-control:toolbar-${toolbar}`;
    if (def && this.textures.exists(UI_ATLAS_KEY)) {
      const key = this.add
        .image(0, 0, UI_ATLAS_KEY, def.base)
        .setName(name)
        .setOrigin(0.5)
        .setDepth(DEPTH.hud + 3);
      placeUiSprite(key, def, rect);
      this.pressableAtlas(key, def, () => void EventBus.emit("track-toolbar-toggled", toolbar));
      // Drawn small at the screen edge; tapped at full size (card C6).
      padImageHit(key, MIN_TOUCH_PX);
    } else {
      this.pressable(
        this.add
          .rectangle(rect.x, rect.y, rect.width, rect.height, 0x8d8878, 1)
          .setName(name)
          .setDepth(DEPTH.hud + 3),
        () => void EventBus.emit("track-toolbar-toggled", toolbar),
      );
    }
    this.toolbarToggleText[toolbar] = this.add
      .text(rect.x, rect.y, "HIDE", {
        fontFamily: "'Press Start 2P', monospace",
        color: "#33302b",
      })
      .setName(`track-display:toolbar-${toolbar}`)
      .setOrigin(0.5)
      .setFontSize(16)
      .setDepth(DEPTH.hud + 4);
  }

  /** One of the shared stretched zone plates, or nothing at all if the atlas is
   *  still in flight. Deliberately NOT a coloured rectangle fallback: a slab of
   *  flat colour over the sky is precisely the thing being removed here, and
   *  the buttons are legible on their own. */
  private plate(sprite: string, rect: { x: number; y: number; width: number; height: number }): void {
    const def = UI_SPRITES[sprite];
    if (!def || !this.textures.exists(UI_ATLAS_KEY)) return;
    const img = this.add.image(0, 0, UI_ATLAS_KEY, def.base).setOrigin(0.5).setDepth(DEPTH.hud);
    placeUiSprite(img, def, rect);
  }

  /** A chrome button on a plate: the real atlas art contain-fitted into its
   *  slot, or a labelled keycap when the atlas has not arrived. */
  private placeButton(
    sprite: string,
    rect: { x: number; y: number; width: number; height: number },
    fire: () => void,
    caption: string,
  ): readonly Phaser.GameObjects.GameObject[] {
    const def = UI_SPRITES[sprite];
    if (def && this.textures.exists(UI_ATLAS_KEY)) {
      const img = this.add
        .image(0, 0, UI_ATLAS_KEY, def.base)
        .setName(`track-control:${sprite}`)
        .setOrigin(0.5)
        .setDepth(DEPTH.hud + 1);
      // Content-fit through the shared helper, so these sit at the same
      // optical size as the identical buttons in every other scene.
      placeUiSprite(img, def, rect);
      this.pressableAtlas(img, def, fire);
      return [img];
    }
    const key = this.add
      .rectangle(rect.x, rect.y, rect.width, rect.height * 0.7, 0x3a3350, 1)
      .setName(`track-control:${sprite}`)
      .setDepth(DEPTH.hud + 1);
    this.pressable(key, fire);
    const label = this.add
      .text(rect.x, rect.y, caption, {
        fontFamily: "'Press Start 2P', monospace",
        color: "#ffe9b0",
      })
      .setOrigin(0.5)
      .setFontSize(28)
      .setDepth(DEPTH.hud + 2);
    return [key, label];
  }

  /** Armed press on an atlas button, swapping to its `-pressed` frame when the
   *  sprite ships one — the same idle/pressed contract `ui-scene.ts` uses. */
  private pressableAtlas(
    img: Phaser.GameObjects.Image,
    def: { base: string; states: Record<string, string> },
    fire: () => void,
  ): void {
    // `states` is keyed by ROLE ("idle" / "pressed" / "seated"), not by frame
    // name — `ui-scene.ts` is the contract. This looked the roles up by frame
    // name instead (`states["btn-track-ride-idle"]`), so both reads always
    // missed, `down` collapsed to `idle`, and every authored `-pressed` frame on
    // this deck was dead: nothing on the side-scroller's header has ever visibly
    // depressed. `pad-key` calls its pressed state `seated`.
    const idle = def.states["idle"] ?? def.base;
    const down = def.states["pressed"] ?? def.states["seated"] ?? idle;
    let armed = false;
    img.setInteractive({ useHandCursor: true });
    img.on("pointerdown", () => { armed = true; img.setFrame(down); });
    img.on("pointerout", () => { armed = false; img.setFrame(idle); });
    img.on("pointerup", () => {
      img.setFrame(idle);
      if (!armed) return;
      armed = false;
      fire();
    });
  }

  /** Armed press: pointerdown arms, pointerout cancels, pointerup fires. The
   *  oval hand-copies this rule at eleven sites; here it exists once. */
  private pressable(target: Phaser.GameObjects.Rectangle, fire: () => void): void {
    let armed = false;
    target.setInteractive({ useHandCursor: true });
    target.on("pointerdown", () => {
      armed = true;
      target.setScale(0.94);
    });
    target.on("pointerout", () => {
      armed = false;
      target.setScale(1);
    });
    target.on("pointerup", () => {
      target.setScale(1);
      if (!armed) return;
      armed = false;
      fire();
    });
  }

  /** Armed press on a two-state sprite: the pressed art IS the feedback, so
   *  there is no scale tween fighting it. */
  private pressableImage(
    img: Phaser.GameObjects.Image,
    idle: string,
    pressed: string,
    fire: () => void,
  ): void {
    let armed = false;
    img.setInteractive({ useHandCursor: true });
    img.on("pointerdown", () => {
      armed = true;
      img.setTexture(pressed);
    });
    img.on("pointerout", () => {
      armed = false;
      img.setTexture(idle);
    });
    img.on("pointerup", () => {
      img.setTexture(idle);
      if (!armed) return;
      armed = false;
      fire();
    });
  }

  /** Every mode switch on the job bar, keyed by kind, so a LATCHED mode can
   *  visibly hold its gold wash whatever art it currently wears. */
  /** Row-2 transport deck state, written by React and never read by the scene. */
  private tempoText: Phaser.GameObjects.Text | undefined;
  private toolbarObjects: Record<TrackToolbarId, TrackChromeObject[]> = {
    header: [],
    jobs: [],
  };
  private toolbarAlpha: Record<TrackToolbarId, Map<TrackChromeObject, number>> = {
    header: new Map(),
    jobs: new Map(),
  };
  private toolbarVisible: Record<TrackToolbarId, boolean> = {
    header: true,
    jobs: true,
  };
  private toolbarToggleText: Partial<Record<TrackToolbarId, Phaser.GameObjects.Text>> = {};
  /** The SEND flow's panel + the state React drives it with. */
  private sendPanel?: SendSongPanel;
  private sendState: SendUiState = { kind: "idle" };
  private modeBtns: Record<string, {
    setLatched: (on: boolean) => void;
    setPending: (on: boolean) => void;
  }> = {};
  private latchedModeKinds = new Set<string>();
  private pendingModeKinds = new Set<string>();
  /** The BACKWARDS switch's latched look — picture or keycap alike. */
  private backwardsLatch: (on: boolean) => void = () => {};

  /** The Lemmings job bar — on the shared transport plate, docked to the
   *  bottom edge. EIGHT switches (geometry trio + night/tunnel/tiny/giant +
   *  BACKWARDS), all latching, all stacking. Keycaps stand in wherever
   *  AR-048/AR-049 have not painted a picture button yet.
   *
   * TWO ROWS OF FOUR, not one row of eight. Eight across the plate gave each
   * switch a ~200px slot, so the 260x120 painted art drew at 0.72 and the
   * picture inside it — a hill, a moon, a mouse — was the size of a thumbnail.
   * The player cannot read the captions (that is the whole reason these are
   * pictures), so a picture too small to identify is a button with no label at
   * all. Four across doubles the column to 416px and the art now draws at 1.25,
   * which is 2.7x the area it had.
   *
   * The plate grows upward to hold the second row (top rim 1090, was 1200) and
   * stops well clear of k.railY — the wheels still stand on visible ground.
   */
  private buildLegend(c: TrackChromeRects): void {
    // Runs off the bottom edge, for the reason `buildTopBar` gives.
    this.plate("panel-transport-v2", c.jobsPlate);
    const slots = c.jobs;

    /** One switch in its shared slot: the painted pair when it exists, a labelled
     *  keycap when it does not. Returns its latched-look setter. Written once —
     *  BACKWARDS used to hand-copy this whole body for its single slot. */
    const switchAt = (
      id: TrackJobId,
      label: string,
      fire: () => void,
    ): { setLatched: (on: boolean) => void; setPending: (on: boolean) => void } => {
      const { x, y, width, height } = slots[id];
      const idle = `trk-btn-${id}`;
      const down = `trk-btn-${id}-pressed`;
      if (this.textures.exists(idle)) {
        // Picture buttons: the player is four and cannot read. The caption is
        // for the adult, so it is only drawn when there is no picture.
        const btn = this.add
          .image(x, y, idle)
          .setName(`track-mode:${id}`)
          .setDepth(DEPTH.hud + 1);
        // Contain-fit each button's MEASURED content into the identical slot,
        // rather than drawing every canvas at one scale. The eight files share
        // a 260x120 canvas but not the plaque inside it — hill fills 258x120,
        // night only 226x73 — so a fixed scale produced a row of buttons at
        // eight different sizes. The idle box is the reference for the pressed
        // frame too: the pressed art is drawn a shade smaller ON PURPOSE, and
        // re-fitting it would cancel exactly that feedback.
        placeUiSprite(
          btn,
          { states: {}, base: idle, content: measureContentBox(this, idle), stretch: false },
          { x, y, width, height },
        );
        this.pressableImage(btn, idle, this.textures.exists(down) ? down : idle, fire);
        let latched = false;
        let pending = false;
        const paint = (): void => {
          if (latched) btn.setTint(0xffd166);
          else if (pending) btn.setTint(0xffe9b0);
          else btn.clearTint();
        };
        return {
          setLatched: (on) => { latched = on; paint(); },
          setPending: (on) => { pending = on; paint(); },
        };
      }
      const swatch = this.add
        .rectangle(x, y, width, height, 0x3a3350, 1)
        .setName(`track-mode:${id}`)
        .setDepth(DEPTH.hud + 1);
      const cap = this.add
        .text(x, y, label, {
          fontFamily: "'Press Start 2P', monospace",
          color: "#ffe9b0",
        })
        .setOrigin(0.5)
        .setFontSize(24)
        .setDepth(DEPTH.hud + 2);
      // Law 8: the response happens THIS frame, even though the sound lands on
      // the next bar.
      this.pressable(swatch, fire);
      let latched = false;
      let pending = false;
      const paint = (): void => {
        swatch.setFillStyle(latched ? 0xffd166 : pending ? 0xffe9b0 : 0x3a3350, 1);
        cap.setColor(latched || pending ? "#2b2440" : "#ffe9b0");
      };
      return {
        setLatched: (on) => { latched = on; paint(); },
        setPending: (on) => { pending = on; paint(); },
      };
    };

    // Row 1 is what the WORLD does; row 2 is what the TRAIN does. BACKWARDS
    // closes the second row because it is the other thing that rewrites how the
    // whole consist sounds without touching the landscape.
    for (const { id, label } of TRACK_JOB_BAR.switches) {
      if (id === "backwards") {
        // Reverses every sampled voice; its own latch, stacks with the modes.
        const backwards = switchAt(id, label, () =>
          void EventBus.emit("track-backwards-toggled"));
        this.backwardsLatch = backwards.setLatched;
      } else {
        const kind: ModeKind = id;
        this.modeBtns[kind] = switchAt(kind, label, () =>
          void EventBus.emit("track-mode-toggled", kind));
      }
    }
  }

  /** React → scene: the set of LATCHED modes. Every latched switch holds a
   *  gold wash so what is on is visible from across the room — a latch nobody
   *  can see is the ×2-lever trap all over again. */
  setModeLatched(kinds: ReadonlySet<string>): void {
    this.latchedModeKinds = new Set(kinds);
    for (const [k, btn] of Object.entries(this.modeBtns)) {
      btn.setLatched(kinds.has(k));
    }
  }

  /** React → scene: modes waiting for a cold Ride start. Cream uses the
   *  existing key tint as acknowledgement; gold remains reserved for a mode
   *  the transport has actually committed. */
  setModePending(kinds: ReadonlySet<string>): void {
    this.pendingModeKinds = new Set(kinds);
    for (const [k, btn] of Object.entries(this.modeBtns)) {
      btn.setPending(kinds.has(k));
    }
  }

  /** React → scene: the BACKWARDS switch's latched look. */
  setBackwards(on: boolean): void {
    this.backwardsLatch(on);
  }

  /** React → scene: the tempo readout between SLOW and FAST. */
  setTempo(bpm: number): void {
    this.committedTempo = bpm;
    // A finger on the slider owns what it shows until it lets go.
    if (this.speedDragging) return;
    this.tempoText?.setText(String(Math.round(bpm)));
    if (this.speedRail) this.speedHandle?.setX(xForBpm(bpm, this.speedRail));
  }

  /** React → scene: independently project one deck's visibility and input.
   *  Child state keeps updating while hidden, so showing it cannot resurrect a
   *  stale latch or make an invisible control clickable. */
  setToolbarVisible(toolbar: TrackToolbarId, visible: boolean): void {
    this.toolbarVisible[toolbar] = visible;
    for (const object of this.toolbarObjects[toolbar]) {
      object.setAlpha(visible ? (this.toolbarAlpha[toolbar].get(object) ?? 1) : 0);
      if (visible) {
        if (object.input) object.input.enabled = true;
      } else if (object.input) {
        object.disableInteractive();
      }
    }
    this.toolbarToggleText[toolbar]?.setText(visible ? "HIDE" : "SHOW");
  }

  /** React → scene: the SEND flow's state (drives the result panel). */
  setSendState(state: SendUiState): void {
    this.sendState = state;
    this.sendPanel?.setUiState(state);
    this.sendPanel?.layout(this.scale.gameSize.width, this.scale.gameSize.height);
  }

  /** Exposed for the e2e bridge: what the SEND UI currently shows. */
  get sendUiState(): SendUiState {
    return this.sendState;
  }

  /** React → scene: NIGHT is a latched atmosphere; TUNNEL starts a bounded,
   *  distance-driven entrance/exit rather than flipping a screen-darkening
   *  rectangle. Repeated React publications do not restart the traversal. */
  setNightTunnel(night: boolean, tunnel: boolean): void {
    this.nightSky?.setVisible(night);
    this.nightShade?.setVisible(night);
    if (tunnel === this.tunnelOn) return;
    this.tunnelOn = tunnel;
    this.tunnelPhase = tunnel ? "entering" : "exiting";
    this.tunnelPhaseDistance = travelPx(this.pos, this.view);
    this.applyTunnelRegions(W, W, W, tunnel);
    if (this.tunnelMouth) {
      this.tunnelMouth
        .setTexture(tunnel ? "trk-tunnel-mouth-left" : "trk-tunnel-mouth-right")
        .setVisible(true);
    }
  }

  /** React → scene: a stopped transport has no distance left with which to
   *  finish TUNNEL's normal travelling exit. Settle it synchronously at that
   *  terminal edge; an ordinary toggle-off still uses `setNightTunnel`'s
   *  animated exit while the train is moving. */
  settleTunnelAtStop(): void {
    this.tunnelOn = false;
    this.tunnelPhase = "off";
    this.tunnelMouth?.setVisible(false);
    for (const layer of this.tunnelLayers()) layer?.setVisible(false);
    this.restoreDaylight();
    for (const lamp of this.tunnelLamps) lamp.setVisible(false);
  }

  private tunnelLayers(): (Phaser.GameObjects.Rectangle | Phaser.GameObjects.TileSprite | undefined)[] {
    return [this.tunnelShade, this.tunnelWall, this.tunnelFloor, this.tunnelCap, this.tunnelRoof];
  }

  /** React → scene: the tiny/giant switches' train size. The whole consist —
   *  spacing included — scales, which IS the joke. */
  setTrainScale(scale: number): void {
    this.trainScale = scale;
  }

  // ── React → scene ────────────────────────────────────────────────────────

  setCars(cars: V3Car[]): void {
    this.cars = cars;
    if (this.ready) this.rebuildSlots();
  }

  /** Absolute song position in bars, straight off the transport. */
  setSongPosition(bars: number): void {
    if (Number.isFinite(bars)) this.pos = bars;
  }

  /** The position last drawn, in bars, or null while the train stands. Read
   *  by the `?perf` recorder, which judges the motion a viewer sees rather
   *  than the clock behind it. */
  get songPosition(): number | null {
    return this.moving ? this.pos : null;
  }

  setMoving(moving: boolean): void {
    const changed = moving !== this.moving;
    this.moving = moving;
    if (!moving) this.speedBars = 0;
    if (changed) this.showRideOrStop();
  }

  /** The transport committed these geometry spans; build them there. One per
   *  kind, stacked freely; order carries recency (last = newest toggle, which
   *  is what the caption follows). */
  setTerrainRides(rides: readonly V3TerrainRide[]): void {
    this.rides.clear();
    for (const ride of rides) this.rides.set(ride.kind, ride);
    this.newestRide = rides.length > 0 ? (rides[rides.length - 1] as V3TerrainRide) : null;
  }

  // ── frame ────────────────────────────────────────────────────────────────

  update(time: number): void {
    if (!this.ready) return;
    const dt = this.lastAt < 0 ? 0 : Math.max(0, (time - this.lastAt) / 1000);
    this.lastAt = time;
    if (dt > 0) {
      const inst = Math.abs(this.pos - this.lastPos) / dt;
      // Smooth, so one long frame does not spike every speed-scaled animation.
      this.speedBars += (inst - this.speedBars) * Math.min(1, dt * 6);
    }
    this.lastPos = this.pos;

    // Parallax. Every offset is floored to a whole pixel inside
    // `parallaxOffset` — a fractional tilePosition makes pixel art shimmer.
    if (this.sky) this.sky.tilePositionX = parallaxOffset(this.pos, this.view, k.parallaxSky);
    if (this.nightSky) this.nightSky.tilePositionX = parallaxOffset(this.pos, this.view, k.parallaxSky);
    if (this.hills) this.hills.tilePositionX = parallaxOffset(this.pos, this.view, k.parallaxHills);
    if (this.trees) this.trees.tilePositionX = parallaxOffset(this.pos, this.view, k.parallaxTrees);
    if (this.ground) this.ground.tilePositionX = parallaxOffset(this.pos, this.view, 1);

    const dist = travelPx(this.pos, this.view);
    this.layoutTunnel(dist);
    // After the tunnel has placed the fringe's crop: a cropped TileSprite keeps
    // its texture pinned to the world only if its own x is part of the phase.
    if (this.fore) {
      this.fore.tilePositionX = parallaxOffset(this.pos, this.view, k.parallaxFore) + this.fore.x;
    }
    this.layoutTerrain();
    this.layoutTrain(dist);
  }

  /** Scroll the authored wall/roof/lamp kit from transport distance. The mouth
   *  advances at the same pixel rate as the world, so it reads as trackside
   *  masonry passing the consist—not a screen wipe. Entry and exit pause with
   *  the train; the world never animates while its clock is stopped. */
  private layoutTunnel(dist: number): void {
    if (this.tunnelPhase === "off") return;
    const moved = Math.abs(dist - this.tunnelPhaseDistance);
    const transitionPx = W + 640;
    const progress = Math.min(1, moved / transitionPx);
    const entering = this.tunnelPhase === "entering";
    const exiting = this.tunnelPhase === "exiting";
    const portalX = entering || exiting
      ? Math.round(W - moved)
      : -640;
    if (entering) {
      // The backdrop changes under the solid left shoulder of the authored
      // mouth; the ground waits for the solid far foot of the mound to cover it.
      // Neither transition can expose a full-height rectangular edge.
      this.applyTunnelRegions(
        portalX,
        portalX + TUNNEL_ENTRY_BACKDROP_INSET,
        portalX + TUNNEL_ENTRY_GROUND_INSET,
        true,
      );
    } else if (exiting) {
      // The right-facing mouth carries daylight in. Its backdrop seam sits
      // inside the stone arch while the lower seam stays under the near mound.
      this.applyTunnelRegions(
        portalX,
        portalX + TUNNEL_EXIT_SEAM_INSET,
        portalX + TUNNEL_EXIT_SEAM_INSET,
        false,
      );
    } else {
      this.applyTunnelRegions(-640, 0, 0, true);
    }
    // ONE rate for the whole structure — the portal's. The wall used to trail
    // at 0.82 and the roof lead at 1.08 as a depth cue, but both are cropped at
    // the portal, so the masonry visibly slid out of and into the entrance.
    // A TileSprite crops in screen space, so its texture phase is offset by
    // its own x to stay pinned to the world while the crop edge moves.
    // (`applyTunnelRegions` writes the phase, every time it moves a crop.)
    const worldOffset = parallaxOffset(this.pos, this.view, 1);

    const lampPitch = 420;
    const lampOffset = lampPitch - (((worldOffset % lampPitch) + lampPitch) % lampPitch);
    const beat = Math.floor(this.pos * BEATS_PER_BAR);
    // Lamps draw in front of the rock, which puts them in front of the mouth
    // too — so they keep clear of its whole 640px canvas, not just the seam.
    const lampHalf = 48;
    const lampLeft = entering ? portalX + 640 + lampHalf : this.tunnelRegion.enclosureX;
    const enclosureRight = exiting
      ? portalX - lampHalf
      : this.tunnelRegion.enclosureX + this.tunnelRegion.enclosureWidth;
    this.tunnelLamps.forEach((lamp, index) => {
      const x = Math.round(index * lampPitch + lampOffset - lampPitch);
      lamp
        .setAlpha(1)
        .setVisible(
          this.tunnelRegion.enclosureWidth > 0
          && x >= lampLeft
          && x <= enclosureRight,
        )
        .setPosition(x, tunnelLampY());
      const key = (beat + index) % 2 === 0 ? "trk-tunnel-lamp-0" : "trk-tunnel-lamp-1";
      if (lamp.texture.key !== key) lamp.setTexture(key);
    });

    if (entering || exiting) {
      this.tunnelMouth
        ?.setVisible(true)
        .setAlpha(1)
        .setPosition(portalX, k.railY);
      const { tailX } = this.consistBounds();
      // A portal is finished when it has crossed the train's tail. For a giant
      // or very long consist whose tail is already off-screen, the mouth's own
      // off-screen edge is the observable terminal bound.
      const crossedTail = portalX <= Math.max(-640, tailX);
      if (crossedTail || progress >= 1) {
        this.tunnelMouth?.setVisible(false);
        if (entering) {
          this.tunnelPhase = "inside";
          this.applyTunnelRegions(-640, 0, 0, true);
        } else {
          this.tunnelPhase = "off";
          for (const layer of this.tunnelLayers()) layer?.setVisible(false);
          this.restoreDaylight();
          for (const lamp of this.tunnelLamps) lamp.setVisible(false);
        }
      }
    }
  }

  /** Resize ordinary scene objects into portal-relative spatial regions.
   *  Backdrop and ground have deliberately different seams: the 640px authored
   *  mound hides the lower handoff, while the arch shoulder hides the upper
   *  one. This stays renderer-independent without reintroducing a global fade. */
  private applyTunnelRegions(
    portalX: number,
    backdropSeam: number,
    groundSeam: number,
    enclosureOnRight: boolean,
  ): void {
    const backdropSeamX = Phaser.Math.Clamp(backdropSeam, 0, W);
    const groundSeamX = Phaser.Math.Clamp(groundSeam, 0, W);
    const enclosureX = enclosureOnRight ? backdropSeamX : 0;
    const enclosureWidth = enclosureOnRight ? W - backdropSeamX : backdropSeamX;
    const daylightX = enclosureOnRight ? 0 : backdropSeamX;
    const daylightWidth = W - enclosureWidth;
    this.tunnelRegion = {
      portalX,
      backdropSeamX,
      groundSeamX,
      enclosureX,
      enclosureWidth,
      daylightX,
      daylightWidth,
    };
    for (const layer of [this.tunnelWall, this.tunnelCap, this.tunnelRoof]) {
      if (!layer) continue;
      layer.setPosition(enclosureX, layer.y).setSize(enclosureWidth, layer.height);
      layer.setVisible(enclosureWidth > 0).setAlpha(1);
    }
    if (this.tunnelShade) {
      this.tunnelShade
        .setPosition(enclosureX, this.tunnelShade.y)
        .setSize(enclosureWidth, this.tunnelShade.height)
        .setVisible(enclosureWidth > 0)
        .setAlpha(0.3);
    }
    if (this.tunnelFloor) {
      const x = enclosureOnRight ? groundSeamX : 0;
      const width = enclosureOnRight ? W - groundSeamX : groundSeamX;
      this.tunnelFloor
        .setPosition(x, this.tunnelFloor.y)
        .setSize(width, this.tunnelFloor.height)
        .setVisible(width > 0)
        .setAlpha(1);
    }
    const worldOffset = parallaxOffset(this.pos, this.view, 1);
    for (const layer of [this.tunnelWall, this.tunnelCap, this.tunnelRoof, this.tunnelFloor]) {
      if (layer) layer.tilePositionX = worldOffset + layer.x;
    }
    const daylightGroundX = enclosureOnRight ? 0 : groundSeamX;
    const daylightGroundWidth = enclosureOnRight ? groundSeamX : W - groundSeamX;
    this.fore
      ?.setPosition(daylightGroundX, k.foreY)
      .setSize(daylightGroundWidth, k.foreH)
      .setVisible(daylightGroundWidth > 0)
      .setAlpha(1);
  }

  private restoreDaylight(): void {
    this.tunnelRegion = {
      portalX: W,
      backdropSeamX: W,
      groundSeamX: W,
      enclosureX: 0,
      enclosureWidth: 0,
      daylightX: 0,
      daylightWidth: W,
    };
    this.fore?.setPosition(0, k.foreY).setSize(W, k.foreH).setVisible(true).setAlpha(1);
  }

  /** One physical support at one bar. Modes still stack musically, but a rigid
   *  bridge deck wins over the hill only under that deck. */
  private supportAtBar(atBar: number): TerrainSpan | null {
    return supportSpanAtBar(
      atBar,
      this.rides.get("hill") ?? null,
      this.rides.get("bridge") ?? null,
    );
  }

  private poseAtX(x: number, wheelbase: number): { lift: number; angle: number } {
    const bar = this.barAtX(x);
    return carPose(bar, wheelbase, this.supportAtBar(bar), this.view.barWidth);
  }

  /** Screen x of the consist's nose, and each car's centre, left to right.
   *  Pure geometry over the car count — no bars involved, because the train is
   *  one object now rather than a bar-indexed frieze. */
  private consistLayout(surge: number): { noseX: number; carX: number[] } {
    const n = this.cars.length;
    // The tiny/giant switches scale the WHOLE consist — bodies and spacing
    // together, or a small train would ride with huge gaps between cars.
    const S = this.trainScale;
    const trainLen = (LOCO_W + n * (CAR_W + k.coupling)) * S;
    // Centre a short train; anchor a long one by the nose and let its tail run
    // off the left, which is what a long train should look like.
    const noseX =
      trainLen + 160 <= W ? (W + trainLen) / 2 : W * k.noseXFrac;
    const carX: number[] = [];
    // Car 0 couples directly behind the locomotive; the rest trail leftward.
    let right = noseX - (LOCO_W + k.coupling) * S;
    for (let i = 0; i < n; i++) {
      carX.push(right - (CAR_W * S) / 2);
      right -= (CAR_W + k.coupling) * S;
    }
    return { noseX: noseX + surge, carX: carX.map((x) => x + surge) };
  }

  private consistBounds(): { noseX: number; tailX: number } {
    const frac = this.pos - Math.floor(this.pos);
    const surge = k.trainSurge * Math.sin(Math.PI * frac) * (this.moving ? 1 : 0);
    const { noseX, carX } = this.consistLayout(surge);
    const tailX = carX.length > 0
      ? Math.min(...carX) - (CAR_W * this.trainScale) / 2
      : noseX - LOCO_W * this.trainScale;
    return { noseX, tailX };
  }

  /** The bar position of a point on screen — the inverse of `barEdgeX`. Each
   *  car reads the terrain at its OWN x, so a long train climbs a hill car by
   *  car instead of teleporting onto it as a block. */
  private barAtX(x: number): number {
    return this.pos + (x - playheadX(this.view)) / this.view.barWidth;
  }

  private layoutTrain(dist: number): void {
    const n = this.cars.length;
    if (n === 0) {
      for (const s of this.slots) s.hide();
      this.locoRoot?.setVisible(false);
      this.locoShadow?.setVisible(false);
      this.nowPost?.setVisible(false);
      this.beatLantern?.setVisible(false);
      return;
    }
    const sounding = ((barAtPlayhead(this.pos) % n) + n) % n;
    const frac = this.pos - Math.floor(this.pos);
    // One forward surge per bar, returning to zero: real motion against the
    // ground with no net drift, so the train never walks out of frame.
    const surge = k.trainSurge * Math.sin(Math.PI * frac) * (this.moving ? 1 : 0);
    const { noseX, carX } = this.consistLayout(surge);
    const bob = bobOffset(dist, this.speedBars, k.bobAmplitudePx);
    const angle = wheelAngle(dist, WHEEL_R);
    const S = this.trainScale;
    const place = (
      x: number,
      body: Phaser.GameObjects.Container,
      shadow: Phaser.GameObjects.Image,
      wheelbase: number,
    ): { lift: number; tilt: number } => {
      const pose = this.poseAtX(x, wheelbase);
      const y = Math.round(k.railY - pose.lift + bob);
      body.setPosition(Math.round(x), y).setRotation(pose.angle).setScale(S);
      shadow
        .setVisible(k.contactShadows)
        .setPosition(Math.round(x), Math.round(k.railY - pose.lift + 10))
        .setRotation(pose.angle)
        .setScale(S * (1 - Math.abs(bob) / 60), S);
      return { lift: pose.lift, tilt: pose.angle };
    };

    this.slots.forEach((s, i) => {
      const car = this.cars[i];
      if (!car) {
        s.hide();
        return;
      }
      const x = carX[i] as number;
      const isNow = i === sounding;
      s.show();
      const pose = this.poseAtX(x, WHEELBASE_BARS);
      s.root
        .setPosition(Math.round(x), Math.round(k.railY - pose.lift + bob))
        .setRotation(pose.angle)
        .setScale(S)
        .setAlpha(1);
      // The coat and the lift are the SAME silhouette as the body, so a car-type
      // swap has to move all of them or the colour ends up on last frame's shape.
      const tex = CAR_BODY_KEY[car.carType] ?? CAR_BODY_KEY.boxcar;
      if (s.body.texture.key !== tex) {
        s.body.setTexture(tex);
        setLiveryTexture(s.coat, tex);
        s.lift.setTexture(tex);
        // A crop is in the texture's own pixels, so it follows every swap.
        for (const img of [s.body, s.coat.fill, s.lift]) cropBodyRail(img, car.carType);
      }
      const tarp = TARP_COVER_KEY[car.carType] ?? TARP_COVER_KEY.boxcar;
      if (s.tarp.texture.key !== tarp) s.tarp.setTexture(tarp);
      s.tarp.setVisible(car.muted);
      s.label.setText(String(car.number));
      if (s.liveryDrawn !== car.livery) {
        s.liveryDrawn = car.livery;
        setLiveryColor(s.coat, colorFor(car.livery));
      }
      this.drawCrew(s, car);
      if (s.soundingDrawn !== isNow) {
        s.soundingDrawn = isNow;
        s.lift.setAlpha(isNow ? k.soundingLift : 0);
      }
      // Law 4: the wheels turn because the world moved, not because time passed.
      s.wheelA.setRotation(angle);
      s.wheelB.setRotation(angle);
      s.shadow
        .setVisible(k.contactShadows)
        .setPosition(Math.round(x), Math.round(k.railY - pose.lift + 10))
        .setRotation(pose.angle)
        .setScale(S * (1 - Math.abs(bob) / 60), S);
    });

    if (this.locoRoot && this.locoShadow) {
      this.locoRoot.setVisible(true);
      place(
        noseX - LOCO_W / 2,
        this.locoRoot,
        this.locoShadow,
        (LOCO_W * 0.56) / this.view.barWidth,
      );
      // Each wheel turns at its OWN radius, so the little pilot wheel spins
      // faster than the driver over the same ground — Law 4 again.
      this.locoWheels.forEach((w, i) =>
        w.setRotation(wheelAngle(dist, LOCO_WHEELS[i]?.r ?? WHEEL_R)),
      );
    }

    // The marker rides with whichever car is sounding.
    if (this.beatLantern) {
      const x = carX[sounding] as number;
      const pose = this.poseAtX(x, WHEELBASE_BARS);
      const slot = this.slots[sounding];
      // Above the car AND above whoever is riding it. The roofline alone put
      // the lamp through the drummer's head — the crew's integrated poses stand
      // proud of the roof, so the roof is not the top of the car. Asking the
      // drawn objects for their own tops means a taller rider pushes the
      // lantern up instead of wearing it.
      let top = k.railY - pose.lift + bob - (slot ? slot.body.height * S : 0);
      for (const rider of slot?.riderImgs ?? []) {
        if (rider.visible) top = Math.min(top, rider.getBounds().top);
      }
      // Anchored by the LOW frame's painted base, not by the canvas edge: both
      // frames are drawn inside a 160px square with the lamp at different
      // heights, so hanging the canvas bottom on that line left the lamp
      // floating half a car above it, detached — which is the exact fault the
      // lantern was drawn to fix in the NOW post. Measured, so a redelivered
      // lantern with different padding still lands where it should.
      const base = (1 - measureContentBox(this, "trk-beat-lantern-low")[3]) * LANTERN_CANVAS;
      const roofY = top + base * S - k.lanternClearance * S;
      // The flick is on the BEAT, read off the transport position — four beats
      // to the bar — not off distance travelled like the bob. A beat lantern
      // that pulsed with the wheels would be a wheel lantern.
      const beat = this.pos * BEATS_PER_BAR;
      const key = beat - Math.floor(beat) < k.beatFlick
        ? "trk-beat-lantern-high"
        : "trk-beat-lantern-low";
      if (this.beatLantern.texture.key !== key && this.textures.exists(key)) {
        this.beatLantern.setTexture(key);
      }
      this.beatLantern
        .setVisible(true)
        .setScale(S)
        .setPosition(Math.round(x), Math.round(roofY));
    } else if (this.nowPost) {
      const x = carX[sounding] as number;
      const pose = this.poseAtX(x, WHEELBASE_BARS);
      this.nowPost
        .setVisible(true)
        .setPosition(Math.round(x), Math.round(k.railY - pose.lift + 16));
    }

    this.puffSmoke(noseX, dist);
  }

  /**
   * How hard it is raining ON THE TRAIN, 0..1 — the overlap between the rain's
   * bar span and the consist, ramped so the squall arrives and leaves instead
   * of switching on. This is what replaces clipping the rain to a rectangle.
   */
  private wetness(span: { x: number; width: number } | null): number {
    if (!span) return 0;
    const { noseX } = this.consistLayout(0);
    const t = noseX - LOCO_W / 2;
    const d =
      t < span.x ? span.x - t : t > span.x + span.width ? t - (span.x + span.width) : 0;
    return Math.max(0, Math.min(1, 1 - d / 760));
  }

  /**
   * Drops bursting on the ballast — the strongest single cue that it is
   * actually raining rather than that a grey filter has been applied.
   *
   * Scattered with a small integer hash rather than `Math.random`, which the
   * architecture guard bans in `src/`: view jitter does not earn an RngPort, and
   * a hash gives the same look while staying replayable.
   */
  private splashRain(spanX: number, spanW: number, wet: number): void {
    if (wet <= 0.15) return;
    this.splashDebt += this.game.loop.delta * wet;
    while (this.splashDebt > 55) {
      this.splashDebt -= 55;
      const sp = this.splashes.find((q) => !q.visible);
      if (!sp) break;
      this.splashSeed = (this.splashSeed * 1103515245 + 12345) & 0x7fffffff;
      const across = (this.splashSeed >>> 8) % Math.max(1, Math.round(spanW));
      sp.setVisible(true)
        .setPosition(Math.round(spanX + across), k.railY + 34)
        .setAlpha(0.9)
        .setScale(0.7);
      this.tweens.add({
        targets: sp,
        scaleX: 1.7,
        scaleY: 0.5,
        alpha: 0,
        duration: 300,
        ease: "Quad.easeOut",
        onComplete: () => sp.setVisible(false),
      });
    }
  }

  /**
   * Chimney smoke, spawned per DISTANCE travelled rather than on a timer, so it
   * thins out as the train slows and stops dead when it does (Law 6). This is
   * the strongest single cue that the train — not the scenery — is the thing
   * moving, which is exactly what the frieze version failed to say.
   */
  private puffSmoke(noseX: number, dist: number): void {
    const EVERY = 46; // px of travel per puff
    if (this.moving) {
      this.smokeDebt += Math.abs(dist - this.smokeNext);
      this.smokeNext = dist;
    } else {
      this.smokeNext = dist;
      this.smokeDebt = 0;
    }
    while (this.smokeDebt >= EVERY) {
      this.smokeDebt -= EVERY;
      const puff = this.smoke.find((p) => !p.visible);
      if (!puff) break;
      puff
        .setVisible(true)
        .setPosition(noseX - LOCO_W * 0.34, k.railY - 210)
        .setScale(0.5)
        .setAlpha(0.85);
      this.tweens.add({
        targets: puff,
        // Drifts up and BACKWARD along the train — the direction it would go if
        // the train were driving forward through still air.
        x: puff.x - 300,
        y: puff.y - 150,
        scale: 1.6,
        alpha: 0,
        duration: 2100,
        ease: "Quad.easeOut",
        onComplete: () => puff.setVisible(false),
      });
    }
  }

  /** Draw one visible interval of the normalized hill texture. Cropping source
   *  pixels and sizing only that crop keeps the authored profile registered to
   *  the same screen span while a rigid bridge removes the middle interval. */
  private layoutMoundSegment(
    image: Phaser.GameObjects.Image,
    segmentLeft: number,
    segmentRight: number,
    hill: { span: { x: number; width: number } },
  ): void {
    const width = segmentRight - segmentLeft;
    if (!(width > 1) || !(hill.span.width > 0)) {
      image.setVisible(false);
      return;
    }
    const u0 = Phaser.Math.Clamp((segmentLeft - hill.span.x) / hill.span.width, 0, 1);
    const u1 = Phaser.Math.Clamp((segmentRight - hill.span.x) / hill.span.width, 0, 1);
    const sourceX = Math.round(u0 * TERRAIN_REF_W);
    const sourceRight = Math.round(u1 * TERRAIN_REF_W);
    image
      .setCrop(sourceX, 0, Math.max(1, sourceRight - sourceX), HILL_PEAK)
      .setPosition(Math.round(segmentLeft), k.railY)
      .setDisplaySize(Math.round(width), HILL_PEAK)
      .setVisible(true);
  }

  private clipToDaylight<T extends { span: { x: number; width: number } }>(item: T | null): T | null {
    if (!item || this.tunnelPhase === "off") return item;
    const seam = this.tunnelRegion.groundSeamX;
    // Entering (and inside) the enclosure is on the right; exiting, on the left.
    const dayLeft = this.tunnelPhase === "exiting" ? seam : 0;
    const dayRight = this.tunnelPhase === "exiting" ? W : seam;
    const left = Math.max(item.span.x, dayLeft);
    const right = Math.min(item.span.x + item.span.width, dayRight);
    return right - left > 0 ? { ...item, span: { x: left, width: right - left } } : null;
  }

  private layoutTerrain(): void {
    // Modes STACK: every geometry kind lays out from its own span, so a
    // mound, a deck and a squall can all be in the world at once.
    const spanOf = (kind: TerrainKind): { ride: V3TerrainRide; span: { x: number; width: number } } | null => {
      const ride = this.rides.get(kind);
      if (!ride) return null;
      const span = terrainSpanX(ride.startBar, ride.endBar, this.pos, this.view);
      return span && span.width > 0 ? { ride, span } : null;
    };
    const hill = spanOf("hill");
    // A tunnel is a stone room with its own floor: a trestle over open water
    // cannot be inside it. The bridge still sounds (modes stack musically) but
    // is only DRAWN in daylight, cut at the portal's ground seam — which the
    // mouth's mound covers. The deck is level, so the train's pose is unchanged.
    // The UNCLIPPED span still shapes everything that follows the support —
    // the mound's cut-out and the deck's own texture phase.
    const bridgeFull = spanOf("bridge");
    const bridge = this.clipToDaylight(bridgeFull);
    const rain = spanOf("rain");

    // Keep the caption over the NEWEST span but inside the screen, so a
    // terrain half off the edge still reads instead of leaving a stray letter.
    const label = this.terrainLabel;
    const newest =
      this.newestRide && this.rides.get(this.newestRide.kind) === this.newestRide
        ? spanOf(this.newestRide.kind)
        : null;
    if (label) {
      // The portal/masonry already announces the tunnel. Keeping a stale
      // BRIDGE/RAIN/HILL caption over that enclosed scene only adds noise and
      // can collide with the train while modes are stacked.
      if (this.tunnelPhase !== "off") {
        label.setVisible(false);
      } else if (newest) {
        const span = newest.span;
        label.setText(newest.ride.kind.toUpperCase()).setVisible(true);
        const halfText = label.width / 2 + 20;
        const wanted = span.x + span.width / 2;
        const lo = Math.max(halfText, span.x + halfText);
        const hi = Math.min(W - halfText, span.x + span.width - halfText);
        label.setPosition(
          Math.round(hi >= lo ? Math.min(hi, Math.max(lo, wanted)) : wanted),
          k.terrainLabelY,
        );
      } else {
        label.setVisible(false);
      }
    }

    // A hill: a real mound the train stands on. Stretched in x only — the
    // profile is normalized across the span, so the silhouette still matches
    // `railLift` at every point.
    this.mound?.setVisible(!!hill);
    this.moundTail?.setVisible(false);
    if (hill && this.mound) {
      // Tunnel masonry is a back wall, not a curtain over the rail support.
      // Raise the existing authored mound above that wall while enclosed so
      // the train never climbs an invisible hill.
      const depth = this.tunnelPhase === "off" ? DEPTH.mound : DEPTH.tunnelBack + 0.15;
      const tint = this.tunnelPhase === "off" ? null : 0x858078;
      for (const segment of [this.mound, this.moundTail]) {
        segment?.setDepth(depth);
        if (tint === null) segment?.clearTint();
        else segment?.setTint(tint);
      }

      const hillLeft = hill.span.x;
      const hillRight = hill.span.x + hill.span.width;
      if (bridgeFull) {
        const bridgeLeft = bridgeFull.span.x;
        const bridgeRight = bridgeFull.span.x + bridgeFull.span.width;
        // Two real cropped images, not a GeometryMask: Phaser 4's WebGL mask
        // path ignored the invisible mask graphics in production even though
        // scene state said a mask existed. Explicit segments have the same
        // renderer behavior in Canvas and WebGL and remain inspectable.
        this.layoutMoundSegment(this.mound, hillLeft, Math.min(hillRight, bridgeLeft), hill);
        if (this.moundTail) {
          this.layoutMoundSegment(
            this.moundTail,
            Math.max(hillLeft, bridgeRight),
            hillRight,
            hill,
          );
        }
      } else {
        this.layoutMoundSegment(this.mound, hillLeft, hillRight, hill);
      }
    }

    // A bridge: the ground falls away and a deck carries the rails across it.
    this.gap?.setVisible(!!bridge);
    this.bridgeDeck?.setVisible(!!bridge);
    this.bridgeWater?.setVisible(!!bridge);
    this.bridgeBankLeft?.setVisible(!!bridge);
    this.bridgeBankRight?.setVisible(!!bridge);
    if (!bridge) {
      for (const pier of this.bridgePiers) pier.setVisible(false);
    }
    if (bridge && this.gap && this.bridgeDeck && this.bridgeWater) {
      const x = Math.round(bridge.span.x);
      const w = Math.round(bridge.span.width);
      const drop = Math.min(
        groundDrop((bridge.ride.startBar + bridge.ride.endBar) / 2, bridge.ride),
        BRIDGE_GAP,
      );
      this.gap.setPosition(x, k.railY + 24);
      this.gap.setSize(w, Math.max(1, drop));

      // Tile/crop the authored kit at native height. Stretching the former
      // single slab is what made the bridge look pasted onto the scene.
      this.bridgeWater.setPosition(x, k.railY + 140).setSize(w, 150);
      this.bridgeWater.tilePositionX = parallaxOffset(this.pos, this.view, 0.45);
      this.bridgeDeck.setPosition(x, k.railY).setSize(w, 170);
      // The deck is one rigid structure with its banks and piers. Its span
      // already moves with transport distance, so scrolling the texture too
      // makes planks and braces slide inside the bridge like a conveyor belt.
      // (A deck clipped at a tunnel portal keeps the phase of its true start.)
      const fullX = Math.round(bridgeFull?.span.x ?? x);
      const fullRight = fullX + Math.round(bridgeFull?.span.width ?? w);
      this.bridgeDeck.tilePositionX = x - fullX;
      // A bank belongs to a real end of the bridge, never to a portal cut.
      this.bridgeBankLeft?.setPosition(x, k.railY).setVisible(x === fullX);
      this.bridgeBankRight?.setPosition(x + w, k.railY).setVisible(x + w === fullRight);

      const pierPitch = 420;
      const firstPier = fullX + pierPitch * 0.72;
      this.bridgePiers.forEach((pier, index) => {
        const px = firstPier + index * pierPitch;
        pier
          .setVisible(px < fullRight - pierPitch * 0.35 && px >= x && px <= x + w)
          .setPosition(Math.round(px), k.railY + 24);
      });
    }

    // Rain: weather in a moving shaft, plus the sky going over.
    // ── weather, not a wall ────────────────────────────────────────────────
    // Two earlier passes clipped the rain to its bar span, which put a hard
    // vertical cut down the middle of the sky and read as a grey box over the
    // scene. Phaser 4 has no `BitmapMask` (only the hard-edged `GeometryMask`),
    // so the edge cannot be feathered — and a wall of rain standing on the
    // track was the wrong idea anyway. What you see coming is the CLOUD; when
    // it arrives the rain falls across the whole screen and then passes.
    const wet = rain ? this.wetness(rain.span) : 0;
    this.cloud?.setVisible(!!rain);
    if (rain && this.cloud) {
      this.cloud.setPosition(Math.round(rain.span.x + rain.span.width / 2), 250);
      this.cloud.setDisplaySize(Math.max(320, rain.span.width * 0.9), 300);
    }
    this.gloom?.setVisible(wet > 0.01);
    if (wet > 0.01 && this.gloom) {
      this.gloom.setPosition(0, 0);
      this.gloom.setDisplaySize(W, H);
      this.gloom.setAlpha(wet);
    }
    this.rainSheet?.setVisible(wet > 0.01);
    if (wet > 0.01 && this.rainSheet) {
      this.rainSheet.setAlpha(0.62 * wet);
      this.rainSheet.setPosition(0, 0);
      this.rainSheet.setSize(W, H);
      // Falls fast and drifts with the world, so it belongs to the scene rather
      // than sitting on the glass in front of it.
      // 0.45 px/ms, not 2.2. At 2.2 the 128 px sheet advanced ~35 px per frame
      // — 27 % of the texture — which aliases into static rather than reading
      // as falling rain. This is the rate that actually looks like weather.
      this.rainSheet.tilePositionY = Math.floor(this.time.now * 0.45);
      this.rainSheet.tilePositionX = parallaxOffset(this.pos, this.view, 1);
      this.splashRain(0, W, wet);
    }
  }

  /** Read-only scene state for tests. A screenshot cannot test speed-scaling,
   *  latch lifecycle, or whether the train stands ON the hill it is drawn over. */
  debugState(): {
    pos: number;
    playheadX: number;
    wheelAngle: number;
    /** The slider as drawn: the speed it shows and where its handle stands. */
    speed: { shown: string | null; handleX: number | null; handleY: number | null; dragging: boolean };
    soundingCarX: number | null;
    soundingCarY: number | null;
    soundingCarAngle: number;
    terrain: { x: number; width: number; kind: string } | null;
    tarpedCars: number;
    bridge: {
      deckWidth: number;
      visiblePiers: number;
      deckX: number | null;
      deckTilePositionX: number | null;
      firstVisiblePierX: number | null;
      visibleStructureAboveJobBar: number;
    };
    tunnel: {
      phase: string;
      wallOffset: number;
      floorOffset: number;
      visibleLamps: number;
      portalX: number;
      backdropSeamX: number;
      groundSeamX: number;
      enclosureX: number;
      enclosureWidth: number;
      daylightX: number;
      daylightWidth: number;
      consistNoseX: number;
      consistTailX: number;
      portalFloorVisible: boolean;
      portalFloorX: number | null;
    };
    wheel: { diameter: number; axleOffset: number };
    pendingModes: string[];
    latchedModes: string[];
    nightVisible: boolean;
    toolbarVisible: Readonly<Record<TrackToolbarId, boolean>>;
    carCount: number;
    hillVisible: boolean;
    hillDepth: number | null;
    hillSegments: { x: number; width: number }[];
  } {
    const dist = travelPx(this.pos, this.view);
    const n = Math.max(1, this.cars.length);
    const sounding = ((barAtPlayhead(this.pos) % n) + n) % n;
    const { carX } = this.consistLayout(0);
    const now = this.cars.length > 0 ? { centreX: carX[sounding] as number } : null;
    const poseX = now ? now.centreX : playheadX(this.view);
    const pose = this.poseAtX(poseX, WHEELBASE_BARS);
    // The probe reports the NEWEST ride — with stacking there can be several,
    // and "the one the kid just picked" is what the tests reason about.
    const newest = this.newestRide;
    const span = newest
      ? terrainSpanX(newest.startBar, newest.endBar, this.pos, this.view)
      : null;
    const consist = this.consistBounds();
    return {
      pos: this.pos,
      playheadX: playheadX(this.view),
      wheelAngle: wheelAngle(dist, WHEEL_R),
      speed: {
        shown: this.tempoText?.text ?? null,
        handleX: this.speedHandle?.x ?? null,
        handleY: this.speedHandle?.y ?? null,
        dragging: this.speedDragging,
      },
      soundingCarX: now ? now.centreX : null,
      soundingCarY: now ? k.railY - pose.lift : null,
      soundingCarAngle: pose.angle,
      terrain: span && newest ? { ...span, kind: newest.kind } : null,
      tarpedCars: this.slots.filter((slot) => slot.tarp.visible).length,
      bridge: {
        deckWidth: this.bridgeDeck?.visible ? this.bridgeDeck.width : 0,
        visiblePiers: this.bridgePiers.filter((pier) => pier.visible).length,
        deckX: this.bridgeDeck?.visible ? this.bridgeDeck.x : null,
        deckTilePositionX: this.bridgeDeck?.visible
          ? this.bridgeDeck.tilePositionX
          : null,
        firstVisiblePierX: this.bridgePiers.find((pier) => pier.visible)?.x ?? null,
        visibleStructureAboveJobBar: Math.max(
          0,
          this.chromeRects.jobsPlate.y - this.chromeRects.jobsPlate.height / 2 - k.railY,
        ),
      },
      tunnel: {
        phase: this.tunnelPhase,
        wallOffset: this.tunnelWall?.tilePositionX ?? 0,
        floorOffset: this.tunnelFloor?.tilePositionX ?? 0,
        visibleLamps: this.tunnelLamps.filter((lamp) => lamp.visible).length,
        ...this.tunnelRegion,
        consistNoseX: consist.noseX,
        consistTailX: consist.tailX,
        portalFloorVisible: false,
        portalFloorX: null,
      },
      wheel: {
        diameter: this.slots[0]?.wheelA.displayWidth ?? 0,
        axleOffset: CAR_W * WHEEL_AT,
      },
      pendingModes: [...this.pendingModeKinds],
      latchedModes: [...this.latchedModeKinds],
      nightVisible: this.nightSky?.visible ?? false,
      toolbarVisible: { ...this.toolbarVisible },
      carCount: this.cars.length,
      hillVisible: this.mound?.visible ?? false,
      hillDepth: this.mound?.visible ? this.mound.depth : null,
      hillSegments: [this.mound, this.moundTail]
        .filter((segment): segment is Phaser.GameObjects.Image => segment?.visible === true)
        .map((segment) => ({ x: segment.x, width: segment.displayWidth })),
    };
  }

  /** Exposed for end-to-end observation; interaction still uses real pixels. */
  get undoOffer(): { offering: boolean; lost: string } {
    return {
      offering: this.undoToast?.offering ?? false,
      lost: this.undoToast?.lost ?? "",
    };
  }

  /** One pooled body per visible slot; the pool only grows. */
  /** Exactly one body per car in the Yard train — the consist IS the train the
   *  kid built, so the pool is sized by that and nothing else. */
  private rebuildSlots(): void {
    const needed = this.cars.length;
    while (this.slots.length < needed) this.slots.push(this.makeSlot(this.slots.length));
    for (let i = needed; i < this.slots.length; i++) this.slots[i]!.hide();
  }

  /** The car's crew rides INSIDE the car, not on top of it (Eric, 2026-08-12).
   *
   *  The mechanism is GAME_FEEL Law 3 — an actor passes BEHIND something: the
   *  riders are inserted at the BOTTOM of the slot's container, so the car
   *  body occludes their lower halves and only head-and-shoulders rise above
   *  the near wall. On a boxcar or hopper that reads as standing in the car;
   *  on a tanker, as riding behind the tank; on a flatcar (a low body) most of
   *  the character shows, standing on the deck. As children of the container
   *  they inherit its pose (climbs, tilts, bob) for free.
   *
   *  Art seam (AR-046): a dropped `track3/ride-<station>-<carType>.png` wins
   *  over `track3/ride-<station>.png`, which wins over the atlas shelf sprite —
   *  per-car integrated poses land file by file with no code change, the same
   *  contract every other track3 slot uses. Rebuilt only when the crew set or
   *  the body art changes, never per frame. */
  /** Where a rider peeks out of each body, in CANVAS px from the art's top —
   *  measured off the delivered `track3/car-*.png`, not eyeballed: the
   *  boxcar's roofline, the hopper's open rim, the tanker's barrel top, the
   *  flatcar's deck lip. The car canvas bottom sits on the railhead at scale
   *  1, so container-space y of the line is `-(canvasH - PEEK_Y)`. */
  private static readonly PEEK_Y: Readonly<Record<CarType, number>> = {
    boxcar: 8,
    hopper: 14,
    tanker: 30,
    flatcar: 10,
  };

  /** The opaque bounds of a rider texture, in its own pixels. Read once per
   *  texture (at most one entry per delivered `ride-*` file) off a scratch
   *  canvas — the files are 120 px, so this is a few thousand samples, on a
   *  crew change and never per frame. */
  private readonly paintedBoxes = new Map<string, Phaser.Geom.Rectangle>();

  private paintedBox(key: string): Phaser.Geom.Rectangle {
    const known = this.paintedBoxes.get(key);
    if (known) return known;
    const source = this.textures.get(key).getSourceImage() as CanvasImageSource & {
      width: number;
      height: number;
    };
    const { width, height } = source;
    let box = new Phaser.Geom.Rectangle(0, 0, width, height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(source, 0, 0);
      const alpha = ctx.getImageData(0, 0, width, height).data;
      let x0 = width, y0 = height, x1 = -1, y1 = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if ((alpha[(y * width + x) * 4 + 3] ?? 0) <= 20) continue;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
      if (x1 >= x0) box = new Phaser.Geom.Rectangle(x0, y0, x1 - x0 + 1, y1 - y0 + 1);
    }
    this.paintedBoxes.set(key, box);
    return box;
  }

  private drawCrew(s: SlotView, car: V3Car): void {
    const key = car.muted ? "covered" : `${car.crew.join("|")}@${s.body.texture.key}`;
    if (key === s.crewDrawn) return;
    s.crewDrawn = key;
    s.riderImgs.forEach((img) => img.destroy());
    s.riderImgs = [];
    if (car.muted) return;
    const peekLineY = -(s.body.height - (TrackV3Scene.PEEK_Y[car.carType] ?? 10));
    // One world size for every rider on every car — the crew are the same
    // creatures wherever they ride; only how much the wall hides varies.
    const SLOT_H = 116;
    const n = car.crew.length;
    // Every rider gets its own share of the roof. The pitch was a fixed 72 px
    // with ~93 px characters, so two fitted and a fourth stood in front of the
    // third — a car with four instruments showed two and a half creatures.
    const { pitch, slotW } = crewLayout(n, CAR_W);
    const SLOT_W = slotW;
    car.crew.forEach((spriteKey, i) => {
      // "inst-drums" → dropped art keys "ride-drums-boxcar" / "ride-drums".
      const station = spriteKey.replace(/^inst-/, "");
      const x = (i - (n - 1) / 2) * pitch;

      // AR-046 per-car INTEGRATED pose: the file carries its own crop (its
      // bottom edge IS the car's peek line — nothing below the wall is in the
      // art), so it draws IN FRONT of the body, bottom-anchored on the line:
      // hands over the rim, elbows on the roof, native to that car's art.
      const perCar = `trk-ride-${station}-${car.carType}`;
      if (this.textures.exists(perCar)) {
        // Fit and centre the PAINTED creature, not its 120 px canvas: the
        // canvases carry up to 33 px of empty margin a side, which shrank and
        // off-centred a narrow character for nothing.
        const box = this.paintedBox(perCar);
        const img = this.add.image(x, peekLineY, perCar);
        img.setOrigin((box.x + box.width / 2) / img.width, 1);
        const fit = Math.min(SLOT_W / box.width, SLOT_H / box.height, 1);
        img.setScale(fit);
        s.root.add(img); // in front — the art brings its own occlusion
        s.riderImgs.push(img);
        return;
      }

      // Interim (generic pose, or the shelf sprite): draw BEHIND the body and
      // let the near wall occlude. Contain-fit the CONTENT, then TOP-ANCHOR it
      // so a third of the drawn character rises above the peek line whatever
      // its aspect — centring instead is how a wide drummer vanished entirely
      // behind a tall wall.
      const generic = `trk-ride-${station}`;
      let img: Phaser.GameObjects.Image;
      if (this.textures.exists(generic)) {
        img = this.add.image(0, 0, generic);
        const fit = Math.min(SLOT_W / img.width, SLOT_H / img.height);
        img.setScale(fit);
        const drawnH = img.height * fit;
        img.setPosition(x, peekLineY - drawnH * 0.32 + drawnH / 2);
      } else if (this.textures.exists(UI_ATLAS_KEY) && UI_SPRITES[spriteKey]) {
        const def = UI_SPRITES[spriteKey]!;
        img = this.add.image(0, 0, UI_ATLAS_KEY, def.base);
        const [cx0, cy0, cx1, cy1] = def.content;
        const contentW = Math.max(1, (cx1 - cx0) * img.width);
        const contentH = Math.max(1, (cy1 - cy0) * img.height);
        const drawnH = contentH * Math.min(SLOT_W / contentW, SLOT_H / contentH);
        placeUiSprite(img, def, {
          x,
          y: peekLineY - drawnH * 0.32 + drawnH / 2,
          width: SLOT_W,
          height: SLOT_H,
        });
      } else {
        return;
      }
      s.root.addAt(img, 0); // BEHIND the body: the near wall is the occluder
      s.riderImgs.push(img);
    });
  }

  private makeSlot(index: number): SlotView {
    const shadow = this.add
      .image(0, 0, "trk-shadow")
      .setOrigin(0.5, 0.5)
      .setDepth(DEPTH.shadow);
    const root = this.add.container(0, 0).setDepth(DEPTH.train);
    // Origin (0.5, 1): the art's bottom edge IS the railhead, so a body needs no
    // per-type offset table — the thing that goes stale the moment art changes.
    const body = this.add.image(0, 0, "trk-car-boxcar").setOrigin(0.5, 1);
    // The livery: the body itself, tinted, plus ONE overlay of its own
    // silhouette. `car-tint.ts` owns what they are and why there are two passes.
    const coat = asLiveryCoat(
      body,
      this.add.image(0, 0, "trk-car-boxcar").setOrigin(0.5, 1),
    );
    const lift = this.add
      .image(0, 0, "trk-car-boxcar")
      .setOrigin(0.5, 1)
      .setAlpha(0)
      .setTint(0xffe9b0)
      .setTintMode(Phaser.TintModes.FILL);
    const tarp = this.add
      .image(0, 0, "trk-tarp-cover-boxcar")
      .setOrigin(0.5, 1)
      .setVisible(false);
    // Wheels go on AFTER the wash: they are iron on every car, and a red or
    // yellow wheel would be the one part of the tint that reads as a mistake.
    const wheelA = this.add
      .image(-CAR_W * WHEEL_AT, -WHEEL_R, "trk-wheel")
      .setDisplaySize(WHEEL_R * 2, WHEEL_R * 2);
    const wheelB = this.add
      .image(CAR_W * WHEEL_AT, -WHEEL_R, "trk-wheel")
      .setDisplaySize(WHEEL_R * 2, WHEEL_R * 2);
    const label = this.add
      .text(0, NAMEPLATE.cy, "1", {
        fontFamily: "'Press Start 2P', monospace",
        color: "#ffe9b0",
        stroke: "#1a1526",
        strokeThickness: 6,
      })
      .setOrigin(0.5)
      .setFontSize(NAMEPLATE.fontPx);
    for (const img of [body, coat.fill, lift]) cropBodyRail(img, "boxcar");
    root.add([body, coat.fill, lift, tarp, wheelA, wheelB, label]);
    const view: SlotView = {
      root, body, coat, lift, tarp, wheelA, wheelB, label, shadow,
      riderImgs: [],
      crewDrawn: "",
      liveryDrawn: -1,
      soundingDrawn: false,
      show: () => {
        root.setVisible(true);
        shadow.setVisible(k.contactShadows);
      },
      hide: () => {
        root.setVisible(false);
        shadow.setVisible(false);
      },
    };
    // Tap a car → choose what to do with THAT car. Armed press like every other
    // control; the press feedback borrows the sounding lift (the cream flood),
    // so no new art channel is invented. Slots are pooled by INDEX and cars are
    // laid out by index, so `this.cars[index]` is always the car this slot is
    // currently wearing.
    const restLift = (): number => (view.soundingDrawn ? k.soundingLift : 0);
    let armed = false;
    body.setInteractive({ useHandCursor: true });
    body.on("pointerdown", () => {
      armed = true;
      lift.setAlpha(Math.max(lift.alpha, 0.4));
    });
    body.on("pointerout", () => {
      armed = false;
      lift.setAlpha(restLift());
    });
    body.on("pointerup", () => {
      lift.setAlpha(restLift());
      if (!armed) return;
      armed = false;
      const car = this.cars[index];
      if (!car) return;
      // The tap itself is selection only. Navigation and muting happen only
      // after a second, explicit choice; the TARP latch merely highlights the
      // corresponding choice instead of secretly changing this gesture.
      this.showCarAction(car);
    });
    view.hide();
    return view;
  }

  /** A fixed HUD chooser rather than a world-space popup that would drift away
   *  from its car during a ride. Existing panel chrome is an honest temporary
   *  surface; the named choices are stable integration points for painted art. */
  private showCarAction(car: V3Car): void {
    this.dismissCarAction();
    // The shared pop-up (`car-chooser.ts`), which the Yard uses too.
    this.closeCarAction = openCarChooser(
      this,
      `CAR ${car.number} — WHAT NEXT?`,
      trackCarActionChoices(car.muted).map((choice) => ({
        objectName: choice.objectName,
        label: choice.label,
        choose: () => this.chooseCarAction(choice.kind, car.id),
      })),
      DEPTH.hud + 20,
    );
  }

  private chooseCarAction(kind: TrackCarActionKind, instanceId: string): void {
    if (kind === "edit") EventBus.emit("track-car-edit", instanceId);
    if (kind === "toggle-mute") EventBus.emit("track-car-mute-toggled", instanceId);
  }

  private closeCarAction: (() => void) | null = null;

  private dismissCarAction(): void {
    this.closeCarAction?.();
    this.closeCarAction = null;
  }
}

interface SlotView {
  readonly root: Phaser.GameObjects.Container;
  readonly body: Phaser.GameObjects.Image;
  /** The livery coat — two overlays of the body's own silhouette. */
  readonly coat: LiveryCoat;
  /** The sounding-car lift — the same silhouette, flooded cream. */
  readonly lift: Phaser.GameObjects.Image;
  readonly tarp: Phaser.GameObjects.Image;
  readonly wheelA: Phaser.GameObjects.Image;
  readonly wheelB: Phaser.GameObjects.Image;
  readonly label: Phaser.GameObjects.Text;
  readonly shadow: Phaser.GameObjects.Image;
  /** The crew standing on the car — children of `root`, so they ride every
   *  transform (position, tilt, bob) for free. */
  riderImgs: Phaser.GameObjects.Image[];
  /** crew keys + body texture last drawn, so riders rebuild only on change. */
  crewDrawn: string;
  /** Last livery applied, so the tint is re-set only when it changes rather
   *  than every frame for every car. */
  liveryDrawn: number;
  soundingDrawn: boolean;
  readonly show: () => void;
  readonly hide: () => void;
}

/**
 * Every texture the scene needs, drawn at runtime.
 *
 * `tex` early-returns when the key already exists, which IS the art-swap seam:
 * load a real texture under the same key in `preload` and the generator below
 * never runs. Nothing else in the file refers to "greybox".
 */
function makeGreyboxTextures(scene: Phaser.Scene, delivered: ReadonlySet<string>): void {
  const g = scene.make.graphics({ x: 0, y: 0 }, false);
  const tex = (key: string, w: number, h: number, draw: () => void): void => {
    // Real art wins — either already resident, or queued from the drop folder
    // this same frame (in which case the texture does not exist YET).
    if (delivered.has(key) || scene.textures.exists(key)) return;
    g.clear();
    draw();
    g.generateTexture(key, w, h);
  };

  tex("trk-sky", 512, 512, () => {
    g.fillStyle(0x87ceeb, 1).fillRect(0, 0, 512, 512);
    g.fillStyle(0xffffff, 0.85);
    g.fillEllipse(120, 120, 220, 80);
    g.fillEllipse(360, 210, 170, 60);
  });

  // Receding planes desaturate and lose contrast — atmospheric perspective is
  // what makes a STATIC frame read as deep. Parallax amplifies depth; it cannot
  // create it.
  tex("trk-hills", 640, 300, () => {
    g.fillStyle(0x9db8a0, 1);
    for (let i = 0; i < 5; i++) g.fillEllipse(i * 160, 250, 360, 300);
  });

  tex("trk-trees", 480, 320, () => {
    g.fillStyle(0x4f7a4a, 1);
    for (let i = 0; i < 6; i++) {
      const x = i * 80 + 40;
      g.fillTriangle(x - 34, 250, x + 34, 250, x, 90);
    }
    g.fillStyle(0x3d6b3a, 1).fillRect(0, 245, 480, 75);
  });

  tex("trk-ground", 320, 460, () => {
    g.fillStyle(0x6f9440, 1).fillRect(0, 0, 320, 460);
    g.fillStyle(0x8a7355, 1).fillRect(0, 22, 320, 60);
    g.fillStyle(0x5d4a36, 1);
    for (let i = 0; i < 8; i++) g.fillRect(i * 40 + 6, 26, 22, 52);
    g.fillStyle(0xb9b9c4, 1).fillRect(0, 24, 320, 8);
    g.fillStyle(0x5f8438, 1).fillRect(0, 96, 320, 364);
  });

  tex("trk-fringe", 360, k.foreH, () => {
    g.fillStyle(0x24421f, 1).fillRect(0, 70, 360, k.foreH - 70);
    g.fillStyle(0x2f5230, 1);
    for (let i = 0; i < 18; i++) {
      const x = i * 20 + 8;
      g.fillTriangle(x - 11, 78, x + 11, 78, x, 2);
    }
  });

  // THE MOUND IS DRAWN FROM THE PROFILE. Not an approximation of it — the same
  // samples the train's height is read from. This is the contract real art has
  // to honour, and drawing it this way is how the greybox proves it is possible.
  tex("trk-mound", TERRAIN_REF_W, HILL_PEAK, () => {
    const samples = liftSamples(
      { kind: "hill", startBar: 0, endBar: 1 },
      TERRAIN_REF_W / 10,
    );
    const pts: Phaser.Math.Vector2[] = [new Phaser.Math.Vector2(0, HILL_PEAK)];
    samples.forEach((lift, i) => {
      const x = (i / (samples.length - 1)) * TERRAIN_REF_W;
      pts.push(new Phaser.Math.Vector2(x, HILL_PEAK - lift));
    });
    pts.push(new Phaser.Math.Vector2(TERRAIN_REF_W, HILL_PEAK));
    g.fillStyle(0x5f8438, 1).fillPoints(pts, true);
    // A rail line following the crest, so the surface reads as track.
    g.lineStyle(7, 0x8a7355, 1).strokePoints(pts.slice(1, -1), false);
  });

  // Diagonal streaks that tile seamlessly in both axes: each streak is drawn
  // twice, offset by the tile size, so the wrap has no seam.
  tex("trk-rain", 128, 128, () => {
    g.fillStyle(0xbcd8f0, 0.9);
    for (let i = 0; i < 7; i++) {
      const x = i * 18;
      for (const dy of [-128, 0]) {
        g.fillTriangle(x, dy, x + 4, dy, x - 14, dy + 128);
        g.fillTriangle(x + 4, dy, x - 10, dy + 128, x - 14, dy + 128);
      }
    }
  });

  // Soft-edged, top-weighted rain wash. Built from strips because Graphics has
  // no gradient fill — 48 columns is more than enough for the edges to stop
  // reading as a cut.
  // Vertical weighting only — heaviest at the cloud base, lightest at the
  // ground. The horizontal fade is the mask's job.
  tex("trk-gloom", 16, 256, () => {
    const ROWS = 32;
    for (let r = 0; r < ROWS; r++) {
      const v = (r + 0.5) / ROWS;
      g.fillStyle(0x24303f, 0.30 * (1 - v * 0.55));
      g.fillRect(0, (r * 256) / ROWS, 16, 256 / ROWS + 1);
    }
  });

  tex("trk-raincloud", 512, 256, () => {
    g.fillStyle(0x5c6472, 1);
    g.fillEllipse(150, 150, 240, 150);
    g.fillEllipse(300, 130, 280, 170);
    g.fillEllipse(420, 155, 200, 130);
    g.fillStyle(0x757f90, 1);
    g.fillEllipse(220, 110, 200, 110);
    g.fillEllipse(360, 100, 170, 95);
    g.fillStyle(0x434b58, 1).fillRect(40, 190, 440, 28);
  });

  tex("trk-splash", 40, 22, () => {
    g.fillStyle(0xd8ecff, 0.95);
    g.fillEllipse(20, 18, 34, 8);
    g.fillRect(6, 6, 4, 10);
    g.fillRect(30, 4, 4, 12);
    g.fillRect(18, 0, 4, 9);
  });

  tex("trk-smoke", 96, 96, () => {
    g.fillStyle(0xf2efe6, 1);
    g.fillCircle(48, 52, 30);
    g.fillCircle(28, 60, 20);
    g.fillCircle(68, 60, 18);
    g.fillCircle(44, 34, 20);
  });

  tex("trk-wheel", WHEEL_R * 2, WHEEL_R * 2, () => {
    g.fillStyle(0x2b2440, 1).fillCircle(WHEEL_R, WHEEL_R, WHEEL_R);
    g.fillStyle(0xb9b9c4, 1).fillCircle(WHEEL_R, WHEEL_R, WHEEL_R * 0.36);
    // A spoke, so rotation is actually visible on a circle.
    g.fillStyle(0xb9b9c4, 1).fillRect(WHEEL_R - 3, 4, 6, WHEEL_R * 0.8);
  });

  g.destroy();
}
