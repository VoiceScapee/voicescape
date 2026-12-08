#!/usr/bin/env python3
"""Download LPC layer strips for the Voicescape office atlases.

Reads tools/manifest.json, downloads each distinct walk.png / idle.png
strip from the upstream Liberated Pixel Cup repo at the pinned commit,
and verifies every strip's dimensions (walk 576x256, idle 128x256).

Usage:
    python3 download.py [--manifest manifest.json] [--layers DIR]
                        [--figures danny,founder,...]

Defaults: manifest next to this script; layers in ~/workspace/tmp/lpc-layers
(durable across restarts -- /tmp is ephemeral and wiped the first build's
layers). A layer file already on disk with the right dimensions is skipped,
so re-runs are cheap and a restart resumes instead of re-downloading.

Upstream: https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator
Pinned commit: 86a3719 (see manifest.json / LPC-NOTES.md section 1).
License election: OGA-BY 3.0 / CC0 only -- see LPC-NOTES.md section 3.
"""
import argparse
import json
import sys
import urllib.request
from pathlib import Path

from PIL import Image

WALK_SIZE = (576, 256)   # 9 frames x 4 direction rows, 64px cells
IDLE_SIZE = (128, 256)   # 2 frames x 4 direction rows, 64px cells


def layer_files(manifest):
    """Yield (url_path, kind, figures, layer_kind) for every distinct strip.

    url_path is relative to spritesheets/; kind is 'walk' or 'idle';
    figures is the set of figure names using this strip (shared layers
    such as the male body appear under many figures).
    The lizard tail is split by color variant on disk, so its entries
    carry explicit walk_file / idle_file (e.g. walk/green.png).
    """
    seen = {}
    for name, fig in manifest["figures"].items():
        for layer in fig["layers"]:
            base = layer["path"]
            for kind, default in (("walk", "walk.png"), ("idle", "idle.png")):
                rel = layer.get(f"{kind}_file", default)
                url_path = f"{base}/{rel}"
                entry = seen.setdefault(url_path, (kind, set(), layer["kind"]))
                entry[1].add(name)
    for url_path, (kind, figures, layer_kind) in seen.items():
        yield url_path, kind, figures, layer_kind


def fetch(url, dest):
    req = urllib.request.Request(url, headers={"User-Agent": "Voicescape-LPC-build/1.0"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        if resp.status != 200:
            raise RuntimeError(f"HTTP {resp.status} for {url}")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(resp.read())


def check_strip(path, kind):
    """Verify one strip's dimensions (walk 576x256, idle 128x256) and
    mode (RGBA).

    LPC-REPAIR (Dec 8 2026, office build — Worker B's run-7 finding):
    the upstream LPC strips are valid palettized PNGs (mode P), not
    RGBA, so the old mode check rejected 35 of 68 strips and the
    download exited 1 even though every byte had arrived. A palettized
    strip composites identically once converted, so a mode-P strip
    with the right dimensions is converted to RGBA in place here and
    then verified like any other — nothing else changed. Dimensions
    are still enforced exactly; a wrong-size strip still fails.
    """
    expected = WALK_SIZE if kind == "walk" else IDLE_SIZE
    with Image.open(path) as im:
        if im.size != expected:
            raise RuntimeError(f"{path}: {kind} strip is {im.size}, expected {expected}")
        if im.mode != "RGBA":
            # Valid upstream strip in a palettized mode: convert in
            # place (P -> RGBA preserves pixels + transparency) and
            # re-check below instead of failing the whole download.
            im.convert("RGBA").save(path)
    with Image.open(path) as im:
        if im.mode != "RGBA":
            raise RuntimeError(f"{path}: mode {im.mode}, expected RGBA")


def main():
    here = Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--manifest", default=str(here / "manifest.json"))
    ap.add_argument("--layers", default=str(Path.home() / "workspace" / "tmp" / "lpc-layers"))
    ap.add_argument("--figures", default="",
                    help="comma-separated figure names to download (default: all)")
    args = ap.parse_args()

    manifest = json.loads(Path(args.manifest).read_text())
    want = set(args.figures.split(",")) if args.figures else None
    if want:
        unknown = want - set(manifest["figures"])
        if unknown:
            sys.exit(f"unknown figures: {sorted(unknown)}")

    layers_dir = Path(args.layers)
    base_url = manifest["base_url"]
    downloaded, skipped, failed = [], [], []
    for url_path, kind, figures, layer_kind in layer_files(manifest):
        if want and not (figures & want):
            continue
        dest = layers_dir / url_path
        if dest.exists():
            try:
                check_strip(dest, kind)
                skipped.append(url_path)
                continue
            except Exception as exc:  # corrupt / wrong size: re-download
                print(f"re-downloading {url_path}: {exc}")
        try:
            fetch(base_url + url_path, dest)
            check_strip(dest, kind)
            downloaded.append(url_path)
            print(f"downloaded {url_path} ({','.join(sorted(figures))}/{layer_kind}/{kind})")
        except Exception as exc:
            failed.append((url_path, str(exc)))
            print(f"FAILED {url_path}: {exc}", file=sys.stderr)

    print(f"\ndownloaded={len(downloaded)} skipped={len(skipped)} failed={len(failed)}")
    if failed:
        sys.exit(1)
    print("All strips present with the expected dimensions.")


if __name__ == "__main__":
    main()
