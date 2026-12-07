# LPC atlas build tools — Voicescape office

Recovered Dec 7 2026 from LPC-NOTES.md §4/§5/§9 (the first build's scripts
lived in ephemeral `/tmp/lpc-build/` and were wiped by a runtime restart).
These live in the repo now so the next roster round does not re-derive them.

## Files

- `manifest.json` — all 12 figures (6 original + 6 roster-expansion) with
  layer paths, measured zPos, and the pinned upstream commit. Edit this
  file to add a figure; the scripts do the rest.
- `download.py` — downloads each distinct walk/idle strip from the upstream
  repo at pinned commit `86a3719` into `~/workspace/tmp/lpc-layers/`
  (durable; `/tmp` is wiped on restart). Verifies strip dimensions
  (walk 576×256, idle 128×256). Skips files already on disk, so a
  restart resumes instead of re-downloading.
- `build_atlas.py` — composites strips in measured z-order into 576×512
  PNG + MINIFIED Phaser 3 JSON Hash atlas (with the extra `animations`
  map), and renders a 5-cell preview contact sheet per figure into
  `~/workspace/tmp/lpc-previews/` for eyeballing (heads must be present —
  the male body base is headless; every human figure needs the
  `head/heads/human/male/` layer).
- `validate.py` — dimensions, JSON parse, 44 frames (36 walk + 8 idle),
  all frames in-bounds, animations reference only existing frames,
  no blank frames. Exit 0 when every atlas passes.
- `credits-new-rows.csv` — 62 staged CREDITS.csv rows for the 6 expansion
  figures (body repeated per figure, human head shared). Append to
  `../CREDITS.csv` when the atlases land (64 → 126 rows).

## Resume procedure (after the download/build confirmation)

```bash
cd frontend/public/office/lpc/tools
python3 download.py            # 52 distinct strips (4 shared + 48 new)
python3 build_atlas.py --figures echo,ash-rook,flaukowski,kannaka,voicescape-webseries,clearance-run-agent
python3 validate.py            # expect 12/12 valid
# eyeball ~/workspace/tmp/lpc-previews/<figure>-preview.png for each figure
cat credits-new-rows.csv | tail -n +2 >> ../CREDITS.csv   # 64 -> 126 rows
du -sb ..                        # lpc/ must stay under ~1 MB
```

To reproduce the original 6 atlases exactly (regression check):
`python3 build_atlas.py --figures danny,founder,buddy,marketing,qa,studio`
then `git diff --stat` should show no PNG change and no JSON content
change (only formatting was minified Dec 7 2026).

## Rules (LPC-NOTES.md §3/§4/§6)

- License election: OGA-BY 3.0 / CC0 only. Never CC-BY-SA or GPL alone.
  Excluded: hairs parted, messy1, bedhead, pixie, swoop, spiked,
  long_messy (+ parted2, messy2/3, bangs, long, loose, high_and_tight,
  longhawk/shorthawk, curtains, mop, pigtails, spiked*); torsos
  jacket/frock/trench/vest; feet slippers, ghillies, hoofs.
- No color tint baked into any sheet; runtime tints/plates carry color.
- New torso/legs/feet variants need their zPos measured from that
  variant's `sheet_definitions` JSON before use (the Dec 7 expansion
  measured: longsleeve2_polo/cardigan 35, tshirt 35, sleeveless2 35,
  cuffed/formal_striped/pantaloons 20, boots_fold/revised/rim 25,
  shoes_revised/sara 15 — all consistent with their category).
- Long hair styles split bg/fg (ponytail, braid, shoulderl, bangslong2…)
  need two layers; single-layer styles only unless the manifest gains
  a bg/fg pair with measured zPos values.
