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
from control_faces import control_face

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
            im = control_face(name, panel_layer(name, im))
            scale = 1
            source_size = {"w": im.width, "h": im.height}
            bounds = im.getbbox() or (0, 0, 1, 1)
            im = im.crop(bounds)
            if im.width > PAGE or im.height > PAGE:
                raise ValueError(f"{name}: runtime sprite exceeds {PAGE}px atlas page")
            sprites.append((name, im, source_size, bounds, scale))
    if washed:
        print(f"keyed a background wash out of {len(washed)} sprite(s):")
        for name, frac in sorted(washed, key=lambda t: -t[1]):
            print(f"  {name:34s} {frac:6.1%} of canvas")
    # shelf-pack, tallest first
    sprites.sort(key=lambda s: -s[1].height)

    pages, shelves = [], []  # shelves: per-page list of [x, y, shelf_h]

    def place(w, h):
        for pi, sh in enumerate(shelves):
            for shelf in sh:
                if shelf[0] + w <= PAGE and shelf[2] >= h:
                    x, y = shelf[0], shelf[1]
                    shelf[0] += w + PAD
                    return pi, x, y
            y_next = sh[-1][1] + sh[-1][2] + PAD
            if y_next + h <= PAGE:
                sh.append([w + PAD, y_next, h])
                return pi, 0, y_next
        pages.append(Image.new("RGBA", (PAGE, PAGE), (0, 0, 0, 0)))
        shelves.append([[w + PAD, 0, h]])
        return len(pages) - 1, 0, 0

    frames_per_page: list[list[dict]] = []
    for name, im, source_size, bounds, scale in sprites:
        pi, x, y = place(im.width, im.height)
        while len(frames_per_page) <= pi:
            frames_per_page.append([])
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
        img.save(f"{out_dir}/{fname}", lossless=True, exact=True, method=6)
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
