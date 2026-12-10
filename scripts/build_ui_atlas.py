#!/usr/bin/env python3
"""Pack the Three-Zone UI chrome (buttons / instruments / panels) into a
Phaser multiatlas so scenes reuse packed pages instead of loading each sprite
separately. Page size and decoded budget live in ui-atlas-policy.json.
Landscape instrument faces share a housing at play resolution. Other frames
preserve source resolution and post-wash RGBA pixels.

Output: public/assets/spritesheets/ui-atlas.json (+ ui-atlas-<n>.webp pages).
Frame names = file stems (btn-play-idle, inst-drums-hover, …), identical to
the old standalone texture keys, so UI_SPRITES state maps don't change.
Re-run after adding/updating any sprite in src/assets/sprites/.
"""
from PIL import Image
import argparse
import glob
import json
import os
from pathlib import Path
from validate_ar069_controls import validate as validate_controls

SRC_DIRS = [
    "src/assets/sprites/buttons",
    "src/assets/sprites/instruments",
    "src/assets/sprites/panels",
    # AR-054's 128x128 drum/tone icons. They are chrome like everything else
    # here — sixteen extra HTTP round-trips per view switch is exactly the cost
    # this atlas exists to remove, and at 128px they pack into leftover space.
    "src/assets/sprites/icons",
]
OUT_DIR = "public/assets/spritesheets"
POLICY = json.loads(Path(__file__).with_name("ui-atlas-policy.json").read_text())
PAGE = POLICY["pageSize"]
PAGE_HEIGHT = POLICY["pageHeight"]
PAD = 2
FRAME_CUTS = json.loads((Path(__file__).resolve().parents[1] / "src/assets/plate-cuts.json").read_text())

# ── the background wash, keyed out here ─────────────────────────────────────
# ART_REQUESTS.md has carried the "TRUE alpha 0 outside the art" rule since
# AR-009 and it has now been broken six times. The sixth is the whole delivered
# chrome set: 40 of 71 files carry a near-uniform dark layer over the ENTIRE
# canvas at alpha 15..163 — a soft halo the generator baked in, not art.
#
# It was invisible for months because every view that used those buttons put
# them on a dark stone plate. The Track's side-scroller puts them on SKY, where
# each keycap draws a grey rectangle around itself and the whole top bar reads
# as floating debug chrome. That is the bug Eric has reported twice.
#
# So the packer keys it out, which is what the contract in ART_REQUESTS says
# engineering does when a wash slips through. Two passes:
#
#   1. FLOOD from the canvas border over pixels below WASH_MAX. Only the
#      background REGION is cleared — a genuinely translucent pixel enclosed by
#      art (a lamp glass, an LCD) is never reachable and survives. A global
#      threshold would eat those; this cannot.
#   2. A dust sweep for wash trapped inside a closed shape (the counter of an
#      arrow, the hole in a loop icon), which the flood cannot reach. Only
#      alpha < DUST_MAX, i.e. far below anything drawn on purpose.
#
# The measured gap makes the thresholds safe rather than tuned: across these
# files the art sits at alpha >= 240 and the wash at <= 175, with under 0.5% of
# pixels anywhere between.
WASH_MAX = 200
DUST_MAX = 40


def dewash(im: Image.Image) -> tuple[Image.Image, int]:
    """Return `im` with its background wash keyed to true alpha 0, and how many
    pixels were cleared (0 = the file already honoured the rule)."""
    w, h = im.size
    alpha = bytearray(im.getchannel("A").tobytes())
    seen = bytearray(w * h)
    stack: list[int] = []

    def push(i: int) -> None:
        if not seen[i] and alpha[i] < WASH_MAX:
            seen[i] = 1
            stack.append(i)

    for x in range(w):
        push(x)
        push((h - 1) * w + x)
    for y in range(h):
        push(y * w)
        push(y * w + w - 1)

    cleared = 0
    while stack:
        i = stack.pop()
        if alpha[i]:
            cleared += 1
            alpha[i] = 0
        x, y = i % w, i // w
        if x > 0:
            push(i - 1)
        if x < w - 1:
            push(i + 1)
        if y > 0:
            push(i - w)
        if y < h - 1:
            push(i + w)

    for i in range(w * h):
        if 0 < alpha[i] < DUST_MAX:
            alpha[i] = 0
            cleared += 1

    if cleared == 0:
        return im, 0
    out = im.copy()
    out.putalpha(Image.frombytes("L", (w, h), bytes(alpha)))
    # Flatten the RGB of cleared pixels to black. Invisible either way, but it
    # collapses hundreds of "transparent but differently coloured" entries the
    # encoder would otherwise store needlessly different invisible pixels.
    out.paste((0, 0, 0, 0), (0, 0, w, h), out.getchannel("A").point(lambda v: 0 if v else 255))
    return out, cleared


def panel_layer(name: str, im: Image.Image) -> Image.Image:
    """Keep only the instrument-specific insert above the shared voice housing.

    Coordinates refer to the 1536x1152 masters. A transparent full-size canvas
    preserves registration through atlas trimming and responsive panel layout.
    """
    if name in FRAME_CUTS:
        # These full-screen machines already repeat individual cuts. Retain
        # just those samples plus a filter margin, at original registration.
        spec = FRAME_CUTS[name]
        depth = spec["depth"]
        a, b = spec["top"]
        y0, y1 = spec["right"]
        boxes = [(a, 0, b, depth)]
        sides = [im.width - depth, 0] if spec["ownLeft"] else [im.width - depth]
        for x in sides:
            boxes.extend([(x, 0, x + depth, depth), (x, y0, x + depth, y1)])
        for tile in spec["tiles"]:
            x, y = tile["x"], tile["y"]
            boxes.append((x, y, x + tile["w"], y + tile["h"]))
        layer = Image.new("RGBA", im.size)
        for x0, y0, x1, y1 in boxes:
            box = (max(0, x0 - PAD), max(0, y0 - PAD),
                   min(im.width, x1 + PAD), min(im.height, y1 + PAD))
            layer.paste(im.crop(box), box[:2])
        return layer
    if name not in ("panel-voice", "panel-keys", "panel-magic"):
        return im
    inserts = {"panel-keys": (104, 371, 1432, 894),
               "panel-magic": (108, 84, 1428, 894)}
    if name in inserts:
        box = inserts[name]
        layer = Image.new("RGBA", im.size)
        layer.paste(im.crop(box), box[:2])
        im = layer
    return im.resize((1152, 864), Image.Resampling.LANCZOS)


def _split_free_rects(
    free_rects: list[tuple[int, int, int, int]],
    px: int,
    py: int,
    pw: int,
    ph: int,
) -> list[tuple[int, int, int, int]]:
    """Subtract a placed padded rectangle from all overlapping free MaxRects and prune contained ones."""
    next_free: list[tuple[int, int, int, int]] = []
    for fx, fy, fw, fh in free_rects:
        if px >= fx + fw or px + pw <= fx or py >= fy + fh or py + ph <= fy:
            next_free.append((fx, fy, fw, fh))
            continue
        if px > fx:
            next_free.append((fx, fy, px - fx, fh))
        if px + pw < fx + fw:
            next_free.append((px + pw, fy, (fx + fw) - (px + pw), fh))
        if py > fy:
            next_free.append((fx, fy, fw, py - fy))
        if py + ph < fy + fh:
            next_free.append((fx, py + ph, fw, (fy + fh) - (py + ph)))
    pruned: list[tuple[int, int, int, int]] = []
    for i, a in enumerate(next_free):
        ax, ay, aw, ah = a
        contained = False
        for j, b in enumerate(next_free):
            if i == j:
                continue
            bx, by, bw, bh = b
            if ax >= bx and ay >= by and ax + aw <= bx + bw and ay + ah <= by + bh:
                if a != b or j < i:
                    contained = True
                    break
        if not contained:
            pruned.append(a)
    return pruned


def _pack_maxrects_page(
    items: list[tuple[str, Image.Image, dict, tuple[int, int, int, int], int]],
    w_lim: int,
    h_lim: int,
    heuristic: str,
) -> tuple[list[tuple[tuple[str, Image.Image, dict, tuple[int, int, int, int], int], int, int]], list]:
    """Pack a greedy MaxRects page within (w_lim, h_lim) under one deterministic heuristic."""
    free_rects = [(0, 0, w_lim, h_lim)]
    placed = []
    rest = []
    for item in items:
        _, im, _, _, _ = item
        w, h = im.width, im.height
        best_pos = None
        best_score = None
        for fx, fy, fw, fh in free_rects:
            if w <= fw and h <= fh:
                rw, rh = fw - w, fh - h
                if heuristic == "bl":
                    score = (fy + h, fx, fy, 0)
                elif heuristic == "bssf":
                    score = (min(rw, rh), max(rw, rh), fy, fx)
                elif heuristic == "baf":
                    score = (fw * fh - w * h, min(rw, rh), fy, fx)
                else:
                    score = (max(rw, rh), min(rw, rh), fy, fx)
                if best_score is None or score < best_score:
                    best_score = score
                    best_pos = (fx, fy)
        if best_pos is None:
            rest.append(item)
        else:
            x, y = best_pos
            free_rects = _split_free_rects(
                free_rects, x, y, min(w + PAD, w_lim - x), min(h + PAD, h_lim - y),
            )
            placed.append((item, x, y))
    return placed, rest


def _tighten_last_page(placed_last: list) -> list:
    """Binary-search tighter width/height bounds on the final atlas page over all heuristics."""
    sorts = [
        lambda s: (-s[1].width * s[1].height, -max(s[1].width, s[1].height), s[0]),
        lambda s: (-max(s[1].width, s[1].height), -s[1].width * s[1].height, s[0]),
        lambda s: (-(s[1].width + s[1].height), -s[1].width * s[1].height, s[0]),
        lambda s: (-s[1].height, -s[1].width, s[0]),
    ]
    raw_items = [item for item, _, _ in placed_last]
    init_w = max(x + item[1].width for item, x, _ in placed_last)
    init_h = max(y + item[1].height for item, _, y in placed_last)
    best = (init_w * init_h, init_h, init_w, -1, placed_last)
    for kfn in sorts:
        ordered = sorted(raw_items, key=kfn)
        for hidx, heuristic in enumerate(("bl", "bssf", "baf", "blsf")):
            p_full, r_full = _pack_maxrects_page(ordered, PAGE, PAGE_HEIGHT, heuristic)
            if r_full:
                continue
            lo_h = max(item[1].height for item in ordered)
            hi_h = max(y + item[1].height for item, _, y in p_full)
            best_h_pack = p_full
            while lo_h <= hi_h:
                mid = (lo_h + hi_h) // 2
                cand_p, cand_r = _pack_maxrects_page(ordered, PAGE, mid, heuristic)
                if not cand_r:
                    best_h_pack = cand_p
                    hi_h = mid - 1
                else:
                    lo_h = mid + 1
            for cand_p in (best_h_pack,):
                uw = max(x + item[1].width for item, x, _ in cand_p)
                uh = max(y + item[1].height for item, _, y in cand_p)
                key = (uw * uh, uh, uw, hidx, cand_p)
                if key < best:
                    best = key

            lo_w = max(item[1].width for item in ordered)
            hi_w = max(x + item[1].width for item, x, _ in p_full)
            best_w_pack = p_full
            while lo_w <= hi_w:
                mid = (lo_w + hi_w) // 2
                cand_p, cand_r = _pack_maxrects_page(ordered, mid, PAGE_HEIGHT, heuristic)
                if not cand_r:
                    best_w_pack = cand_p
                    hi_w = mid - 1
                else:
                    lo_w = mid + 1
            uw = max(x + item[1].width for item, x, _ in best_w_pack)
            uh = max(y + item[1].height for item, _, y in best_w_pack)
            key = (uw * uh, uh, uw, hidx, best_w_pack)
            if key < best:
                best = key
    return best[4]


def _pack_maxrects(sprites: list[tuple[str, Image.Image, dict, tuple[int, int, int, int], int]]) -> list[list]:
    """Select the smallest deterministic MaxRects multi-page layout."""
    sorts = [
        lambda s: (-s[1].width * s[1].height, -max(s[1].width, s[1].height), s[0]),
        lambda s: (-max(s[1].width, s[1].height), -s[1].width * s[1].height, s[0]),
        lambda s: (-(s[1].width + s[1].height), -s[1].width * s[1].height, s[0]),
        lambda s: (-s[1].height, -s[1].width, s[0]),
    ]
    heuristics = ("bl", "bssf", "baf", "blsf")
    best_pages = None
    best_key = None
    for sidx, kfn in enumerate(sorts):
        ordered = sorted(sprites, key=kfn)
        for hidx, heuristic in enumerate(heuristics):
            rem = ordered
            trial_pages = []
            while rem:
                placed, rem = _pack_maxrects_page(rem, PAGE, PAGE_HEIGHT, heuristic)
                assert placed
                trial_pages.append(placed)
            used_bytes = sum(
                max(x + item[1].width for item, x, _ in pl)
                * max(y + item[1].height for item, _, y in pl)
                * 4
                for pl in trial_pages
            )
            key = (len(trial_pages), used_bytes, sidx, hidx)
            if best_key is None or key < best_key:
                best_key = key
                best_pages = trial_pages
    assert best_pages
    best_pages[-1] = _tighten_last_page(best_pages[-1])
    return best_pages


def main(out_dir: str = OUT_DIR) -> None:
    validate_controls()
    sprites = []
    washed = []
    for d in SRC_DIRS:
        for f in sorted(glob.glob(f"{d}/*.png")):
            im = Image.open(f).convert("RGBA")
            name = os.path.splitext(os.path.basename(f))[0]
            im, cleared = dewash(im)
            if cleared:
                washed.append((name, cleared / (im.width * im.height)))
            im = panel_layer(name, im)
            scale = 1
            source_size = {"w": im.width, "h": im.height}
            bounds = im.getbbox() or (0, 0, 1, 1)
            im = im.crop(bounds)
            if im.width > PAGE or im.height > PAGE_HEIGHT:
                raise ValueError(f"{name}: runtime sprite exceeds {PAGE}×{PAGE_HEIGHT}px atlas page")
            sprites.append((name, im, source_size, bounds, scale))
    if washed:
        print(f"keyed a background wash out of {len(washed)} sprite(s):")
        for name, frac in sorted(washed, key=lambda t: -t[1]):
            print(f"  {name:34s} {frac:6.1%} of canvas")

    packed_pages = _pack_maxrects(sprites)
    pages = [Image.new("RGBA", (PAGE, PAGE_HEIGHT), (0, 0, 0, 0)) for _ in packed_pages]
    frames_per_page: list[list[dict]] = [[] for _ in packed_pages]
    for pi, placements in enumerate(packed_pages):
        for (name, im, source_size, bounds, scale), x, y in placements:
            pages[pi].paste(im, (x, y))
            frames_per_page[pi].append({
                "filename": name,
                "frame": {"x": x, "y": y, "w": im.width, "h": im.height},
                "rotated": False,
                "trimmed": True,
                "spriteSourceSize": {"x": bounds[0], "y": bounds[1], "w": im.width, "h": im.height},
                "sourceSize": source_size,
                "runtimeScale": scale,
            })

    sizes = [(max(f["frame"]["x"] + f["frame"]["w"] for f in frames),
              max(f["frame"]["y"] + f["frame"]["h"] for f in frames))
             for frames in frames_per_page]
    decoded_bytes = sum(w * h * 4 for w, h in sizes)
    # Fail before replacing any output; never silently omit art to fit a budget.
    if decoded_bytes > POLICY["maxDecodedBytes"]:
        raise ValueError(f"UI atlas needs {decoded_bytes} decoded bytes; "
                         f"budget is {POLICY['maxDecodedBytes']}. Improve packing or split residency; do not reduce art detail.")
    os.makedirs(out_dir, exist_ok=True)
    for old in glob.glob(f"{out_dir}/ui-atlas-*.png") + glob.glob(f"{out_dir}/ui-atlas-*.webp"):
        os.remove(old)
    textures = []
    total = 0
    for pi, page in enumerate(pages):
        # Crop unused rows AND columns. PNG compression does not save GPU memory.
        used_w, used_h = sizes[pi]
        img = page.crop((0, 0, used_w, used_h))
        fname = f"ui-atlas-{pi}.webp"
        img.save(f"{out_dir}/{fname}", lossless=True, exact=True, quality=100, method=6)
        total += os.path.getsize(f"{out_dir}/{fname}")
        textures.append({
            "image": fname,
            "format": "RGBA8888",
            "size": {"w": used_w, "h": used_h},
            "scale": 1,
            "frames": frames_per_page[pi],
        })
    json.dump({"textures": textures, "meta": {"app": "build_ui_atlas.py", "version": "3.0",
                                            "runtimeScale": 1}},
              open(f"{out_dir}/ui-atlas.json", "w"))
    print(f"packed {len(sprites)} sprites into {len(pages)} page(s), {total / 1e6:.1f}MB total")
    print(f"decoded RGBA: {decoded_bytes / 2**20:.2f} MiB / {POLICY['maxDecodedBytes'] / 2**20:.0f} MiB budget")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-dir", default=OUT_DIR)
    args = parser.parse_args()
    main(args.output_dir)
