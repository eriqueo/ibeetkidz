"""Verify the release asset comparisons from the NBR experiment.

python verify-art.py ORIGINAL_DIST CANONICAL_SHEETS PR35_DIST TERRAIN_DIST FINAL_DIST
Requires Pillow and NumPy. CANONICAL_SHEETS is public/assets/spritesheets in
the final checkout. The browser decoder comparison lives in atlas-delivery.spec.ts.
"""
import hashlib
import json
import re
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def rgba(path):
    return np.asarray(Image.open(path).convert("RGBA"))


def visible(pixels):
    result = pixels.copy()
    result[result[:, :, 3] == 0] = 0
    return result


def frames(directory):
    result = {}
    for texture in json.loads((directory / "ui-atlas.json").read_text())["textures"]:
        page = rgba(directory / texture["image"])
        for frame in texture["frames"]:
            x, y, w, h = (frame["frame"][key] for key in ("x", "y", "w", "h"))
            name = frame["filename"]
            assert name not in result, name
            cut = visible(page[y:y + h, x:x + w])
            result[name] = (frame["sourceSize"], frame["spriteSourceSize"], hashlib.sha256(cut).digest())
    return result


def assets(dist):
    return {re.sub(r"-[A-Za-z0-9_-]{8}$", "", p.stem): p for p in (dist / "assets").glob("*.webp")}


def sampled_rows(name, height):
    rows = np.ones(height, dtype=bool)
    if name in ("tunnel-roof", "tunnel-wall"):
        rows[:] = False
        rows[:2] = rows[-2:] = True
        if name == "tunnel-wall":
            rows[268:] = True
        else:
            rows[18:92] = True
            rows[338:] = True
    return rows


def main(original, canonical, compressed, terrain, final):
    original_frames = frames(original / "assets/spritesheets")
    assert frames(canonical) == original_frames
    print(f"{len(original_frames)} frames match in color, alpha, size and registration")
    logical_area = sum(size["w"] * size["h"] for size, _, _ in original_frames.values())
    trimmed_area = sum(crop["w"] * crop["h"] for _, crop, _ in original_frames.values())
    distinct = {(crop["w"], crop["h"], digest) for _, crop, digest in original_frames.values()}
    print(f"{len(distinct)} distinct trimmed frames; {trimmed_area:,} of {logical_area:,} logical pixels")
    before, middle, after = map(assets, (compressed, terrain, final))
    mirrors = {"tunnel-mouth-right", "bridge-far-bank-right"}
    assert set(before) - mirrors == set(middle) == set(after)
    changes = set()
    for name, path in sorted(before.items()):
        key = name.replace("-right", "-left") if name in mirrors else name
        a, b, c = rgba(path), rgba(middle[key]), rgba(after[key])
        if name in mirrors:
            b, c = b[:, ::-1], c[:, ::-1]
        assert a.shape == b.shape == c.shape, name
        rows = sampled_rows(name, len(a))
        assert np.array_equal(visible(a[rows]), visible(b[rows])), name
        assert np.array_equal(b[:, :, 3], c[:, :, 3]), name
        mask = c[:, :, 3] > 0
        difference = np.abs(b[:, :, :3].astype("int16") - c[:, :, :3])
        maximum = int(difference[mask].max()) if mask.any() else 0
        assert maximum <= 1, (name, maximum)
        if maximum:
            changes.add(name)
            print(f"{name}: maximum visible RGB error {maximum}, identical alpha")
    assert changes == {"bridge-deck-tile", "ground", "car-open-flatcar", "tunnel-roof", "tunnel-floor", "tunnel-wall"}
    print(f"{len(before)} standalone images verified")


if __name__ == "__main__":
    main(*(Path(arg) for arg in sys.argv[1:]))
