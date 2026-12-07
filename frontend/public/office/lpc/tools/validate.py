#!/usr/bin/env python3
"""Validate LPC atlases in frontend/public/office/lpc/.

Checks every <figure>.png + <figure>.json pair:
  - PNG exists and is 576x512 RGBA
  - JSON parses and is the Phaser 3 Hash format with 44 frames
    (36 walk + 8 idle) on the 576x512 grid
  - every frame rectangle is in-bounds
  - the `animations` map references only existing frames
  - no frame is fully blank (catches a missing layer -- e.g. the
    headless-body bug from the first build, where the human head
    layer was omitted)

Usage:
    python3 validate.py [--dir DIR] [--figures danny,founder,...]
Defaults: DIR = the lpc/ directory (one level up from tools/).
Exit code 0 when every atlas passes, 1 otherwise.
"""
import argparse
import json
import sys
from pathlib import Path

from PIL import Image

SHEET_W, SHEET_H = 576, 512
FRAME = 64
DIRS = ["up", "left", "down", "right"]
EXPECTED_FRAMES = ([f"walk_{d}_{i}" for d in DIRS for i in range(9)]
                   + [f"idle_{d}_{i}" for d in DIRS for i in range(2)])


def frame_is_blank(sheet, fx, fy):
    cell = sheet.crop((fx, fy, fx + FRAME, fy + FRAME))
    # Blank = every pixel fully transparent.
    return cell.getchannel("A").getextrema() == (0, 0)


def validate_pair(png_path, json_path):
    errors = []
    atlas = json.loads(json_path.read_text())
    textures = atlas.get("textures", [])
    if len(textures) != 1:
        errors.append(f"textures: expected 1 entry, got {len(textures)}")
        return errors
    tex = textures[0]
    size = tex.get("size", {})
    if (size.get("w"), size.get("h")) != (SHEET_W, SHEET_H):
        errors.append(f"json size {size}, expected {SHEET_W}x{SHEET_H}")
    if tex.get("image") != png_path.name:
        errors.append(f"json image {tex.get('image')!r} != {png_path.name!r}")
    frames = {f["filename"]: f for f in tex.get("frames", [])}
    missing = [n for n in EXPECTED_FRAMES if n not in frames]
    extra = [n for n in frames if n not in EXPECTED_FRAMES]
    if missing:
        errors.append(f"missing frames: {missing}")
    if extra:
        errors.append(f"unexpected frames: {extra}")
    for name, f in frames.items():
        fr = f.get("frame", {})
        x, y, w, h = fr.get("x"), fr.get("y"), fr.get("w"), fr.get("h")
        if (w, h) != (FRAME, FRAME):
            errors.append(f"{name}: size {w}x{h}, expected 64x64")
        if not (isinstance(x, int) and isinstance(y, int)
                and 0 <= x <= SHEET_W - FRAME and 0 <= y <= SHEET_H - FRAME):
            errors.append(f"{name}: frame rect out of bounds: {fr}")
    animations = atlas.get("animations", {})
    for anim, spec in animations.items():
        for fname in spec.get("frames", []):
            if fname not in frames:
                errors.append(f"animation {anim} references missing frame {fname}")
    with Image.open(png_path) as im:
        if im.size != (SHEET_W, SHEET_H):
            errors.append(f"png size {im.size}, expected {SHEET_W}x{SHEET_H}")
        if im.mode != "RGBA":
            errors.append(f"png mode {im.mode}, expected RGBA")
        sheet = im.convert("RGBA")
        for name in EXPECTED_FRAMES:
            f = frames.get(name)
            if not f:
                continue
            fr = f["frame"]
            if frame_is_blank(sheet, fr["x"], fr["y"]):
                errors.append(f"blank frame: {name}")
    return errors


def main():
    here = Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--dir", default=str(here.parent))
    ap.add_argument("--figures", default="",
                    help="comma-separated figure names to validate (default: all *.json)")
    args = ap.parse_args()

    lpc_dir = Path(args.dir)
    if args.figures:
        names = args.figures.split(",")
    else:
        names = sorted(p.stem for p in lpc_dir.glob("*.json"))
    failed = 0
    for name in names:
        png_path, json_path = lpc_dir / f"{name}.png", lpc_dir / f"{name}.json"
        problems = []
        if not png_path.exists():
            problems.append("missing png")
        if not json_path.exists():
            problems.append("missing json")
        if not problems:
            try:
                problems = validate_pair(png_path, json_path)
            except Exception as exc:
                problems = [f"validation crashed: {exc}"]
        if problems:
            failed += 1
            print(f"FAIL {name}:")
            for p in problems:
                print(f"  - {p}")
        else:
            print(f"PASS {name} (44 frames, animations OK, no blank frames)")
    print(f"\n{len(names) - failed}/{len(names)} atlases valid")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
