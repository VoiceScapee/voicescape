#!/usr/bin/env python3
"""Composite LPC layer strips into 576x512 Phaser 3 atlases.

Reads tools/manifest.json, composites each figure's walk + idle strips in
the measured z-order (LPC-NOTES.md section 4), and writes:
    <figure>.png   576x512 trimmed sheet (9 cols x 8 rows of 64px cells)
    <figure>.json  Phaser 3 JSON Hash atlas, MINIFIED, with the extra
                   top-level `animations` map (walk/idle frame lists)
    previews/<figure>-preview.png  5-cell contact sheet for eyeballing
                   (walk_up/left/down/right mid-stride + idle_down_0)

Layout (LPC-NOTES.md section 4): strip row order is Up, Left, Down, Right.
Sheet rows: walk_up 0, walk_left 1, walk_down 2, walk_right 3, idle_up 4,
idle_left 5, idle_down 6, idle_right 7. Walk frames occupy cols 0-8;
idle frames cols 0-1; all other cells stay fully transparent.
No color tint is baked in -- runtime tints/plates carry color.

Usage:
    python3 build_atlas.py [--manifest manifest.json] [--layers DIR]
                           [--out DIR] [--preview-dir DIR]
                           [--figures danny,founder,...]
Defaults: layers ~/workspace/tmp/lpc-layers, out = the lpc/ directory
(one level up from tools/), previews ~/workspace/tmp/lpc-previews.
"""
import argparse
import json
from pathlib import Path

from PIL import Image

FRAME = 64
SHEET_W, SHEET_H = 576, 512
DIRS = ["up", "left", "down", "right"]
WALK_ROWS = {"up": 0, "left": 1, "down": 2, "right": 3}
IDLE_ROWS = {"up": 4, "left": 5, "down": 6, "right": 7}


def frame_names():
    names = []
    for d in DIRS:
        names += [f"walk_{d}_{i}" for i in range(9)]
    for d in DIRS:
        names += [f"idle_{d}_{i}" for i in range(2)]
    return names


def frame_xy(name):
    kind, d, n = name.split("_")
    n = int(n)
    y = (WALK_ROWS if kind == "walk" else IDLE_ROWS)[d]
    return n * FRAME, y * FRAME


def build_atlas_json(name):
    frames = []
    for fname in frame_names():
        x, y = frame_xy(fname)
        frames.append({
            "filename": fname, "rotated": False, "trimmed": False,
            "sourceSize": {"w": FRAME, "h": FRAME},
            "spriteSourceSize": {"x": 0, "y": 0, "w": FRAME, "h": FRAME},
            "frame": {"x": x, "y": y, "w": FRAME, "h": FRAME},
        })
    animations = {}
    for d in DIRS:
        animations[f"walk_{d}"] = {
            "frames": [f"walk_{d}_{i}" for i in range(9)],
            "frameRate": 10, "repeat": -1}
        animations[f"idle_{d}"] = {
            "frames": [f"idle_{d}_{i}" for i in range(2)],
            "frameRate": 2, "repeat": -1}
    return {
        "textures": [{
            "image": f"{name}.png", "format": "RGBA8888",
            "size": {"w": SHEET_W, "h": SHEET_H}, "scale": 1,
            "frames": frames,
        }],
        "animations": animations,
        "meta": {
            "app": "https://liberatedpixelcup.github.io/Universal-LPC-Spritesheet-Character-Generator/",
            "version": "1.0", "image": f"{name}.png", "format": "RGBA8888",
            "size": {"w": SHEET_W, "h": SHEET_H}, "scale": 1, "smartupdate": "",
        },
    }


def composite(figure, layers_dir):
    """Composite one figure's strips into a 576x512 RGBA sheet."""
    sheet = Image.new("RGBA", (SHEET_W, SHEET_H), (0, 0, 0, 0))
    layers = sorted(figure["layers"], key=lambda layer: layer["z"])
    for layer in layers:
        base = Path(layer["path"])
        walk_rel = layer.get("walk_file", "walk.png")
        idle_rel = layer.get("idle_file", "idle.png")
        walk = Image.open(layers_dir / base / walk_rel).convert("RGBA")
        idle = Image.open(layers_dir / base / idle_rel).convert("RGBA")
        if walk.size != (576, 256):
            raise RuntimeError(f"{base}: walk strip {walk.size}, expected 576x256")
        if idle.size != (128, 256):
            raise RuntimeError(f"{base}: idle strip {idle.size}, expected 128x256")
        for d in DIRS:
            row = DIRS.index(d)
            for i in range(9):  # walk: 9 frames per direction
                cell = walk.crop((i * FRAME, row * FRAME,
                                  (i + 1) * FRAME, (row + 1) * FRAME))
                x, y = frame_xy(f"walk_{d}_{i}")
                sheet.alpha_composite(cell, (x, y))
            for i in range(2):  # idle: 2 frames per direction
                cell = idle.crop((i * FRAME, row * FRAME,
                                  (i + 1) * FRAME, (row + 1) * FRAME))
                x, y = frame_xy(f"idle_{d}_{i}")
                sheet.alpha_composite(cell, (x, y))
    return sheet


def preview(sheet, dest):
    """5-cell contact sheet: mid-stride walk in 4 directions + idle_down_0."""
    cells = [sheet.crop((*frame_xy(f"walk_{d}_4"), frame_xy(f"walk_{d}_4")[0] + FRAME,
                         frame_xy(f"walk_{d}_4")[1] + FRAME)) for d in DIRS]
    cells.append(sheet.crop((*frame_xy("idle_down_0"),
                             frame_xy("idle_down_0")[0] + FRAME,
                             frame_xy("idle_down_0")[1] + FRAME)))
    out = Image.new("RGBA", (FRAME * len(cells) * 2, FRAME * 2), (255, 255, 255, 255))
    for i, cell in enumerate(cells):
        out.alpha_composite(cell.resize((FRAME * 2, FRAME * 2), Image.NEAREST),
                            (i * FRAME * 2, 0))
    out.save(dest)


def main():
    here = Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--manifest", default=str(here / "manifest.json"))
    ap.add_argument("--layers", default=str(Path.home() / "workspace" / "tmp" / "lpc-layers"))
    ap.add_argument("--out", default=str(here.parent))
    ap.add_argument("--preview-dir", default=str(Path.home() / "workspace" / "tmp" / "lpc-previews"))
    ap.add_argument("--figures", default="",
                    help="comma-separated figure names to build (default: all)")
    args = ap.parse_args()

    manifest = json.loads(Path(args.manifest).read_text())
    want = set(args.figures.split(",")) if args.figures else None
    if want:
        unknown = want - set(manifest["figures"])
        if unknown:
            raise SystemExit(f"unknown figures: {sorted(unknown)}")

    out_dir, preview_dir = Path(args.out), Path(args.preview_dir)
    preview_dir.mkdir(parents=True, exist_ok=True)
    for name, fig in manifest["figures"].items():
        if want and name not in want:
            continue
        sheet = composite(fig, Path(args.layers))
        png_path = out_dir / f"{name}.png"
        sheet.save(png_path, optimize=True)
        atlas = build_atlas_json(name)
        json_path = out_dir / f"{name}.json"
        # MINIFIED: separators without spaces -- saves ~75 KB across 12 figures.
        json_path.write_text(json.dumps(atlas, separators=(",", ":")))
        preview(sheet, preview_dir / f"{name}-preview.png")
        print(f"{name}: {png_path.stat().st_size} B png, "
              f"{json_path.stat().st_size} B json (minified)")


if __name__ == "__main__":
    main()
