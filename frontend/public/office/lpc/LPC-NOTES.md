# LPC Atlas Sourcing — Voicescape Agents Office

**Status: BUILD COMPLETE Dec 7 2026 — 6 `.png` + `.json` atlases written
(173.9 KB total), validated (§9). Brandon confirmed the download Dec 6
21:51 EST ("Yes, download the LPC sprite sheets").**
Written 2026-12-06/07 · worktree `~/workspace/tmp/office-looks-dec06`,
branch `danny/office-unique-looks-dec06` (base `origin/master ee3705ca`).
Plan source: `~/workspace/goals/build-and-launch-voicescape/files/agents-office-unique-looks-deep-dive-2026-12-06.md` §3.

## 1. What was sourced

Source: **Liberated Pixel Cup Universal Spritesheet Character Generator**
— https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator
— master @ commit `86a3719` ("Merge pull request #610 from wrenlatch/fix/windows-node-tests")
— live generator: https://liberatedpixelcup.github.io/Universal-LPC-Spritesheet-Character-Generator/
— upstream `CREDITS.csv` (3.8 MB, 47,748 lines, covers every file in
`spritesheets/`), read via the raw GitHub URL on 2026-12-06/07. Every
filename / author / license / URL in our `CREDITS.csv` was copied verbatim
from that upstream file at the line numbers noted in §7.

All layer files live under `spritesheets/` in that repo, e.g.
`spritesheets/body/bodies/male/walk.png`. At build time, download each file
from
`https://raw.githubusercontent.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator/86a3719ee4a7e2e9fb27c7c152e29a741d3e930a/spritesheets/<path>`
(pinning the commit above so the build is reproducible).

## 2. Characters and layers

All six characters use the **male body** (`body/bodies/male/`). Distinctness
at 64×64 comes from head / hair / torso / legs / feet (plus danny's lizard
head + tail, and danny's teal via Phaser `setTint` at runtime — never baked
into the sheet). Bacon keeps his existing code-drawn dino — **no sheet**.

| Character | Body | Head / hair | Torso | Legs | Feet |
|---|---|---|---|---|---|
| **danny** — teal lizard, NO horns, rounded snout, short tail | male | lizard head `head/heads/lizard/male/` + tail `body/tail/lizard/alt/adult/` (bg + fg) | sleeveless1 `torso/clothes/sleeveless/sleeveless1/male/` | pants `legs/pants/male/` | — (bare lizard feet) |
| **founder** — business-like | male | hair plain `hair/plain/adult/` | longsleeve `torso/clothes/longsleeve/longsleeves/male/` | formal `legs/formal/male/` | shoes basic `feet/shoes/basic/male/` |
| **buddy** — support | male | hair page `hair/page/adult/` | longsleeve (same as founder) | overalls `legs/pants2/male/` | boots basic `feet/boots/basic/male/` |
| **marketing** — loud / creative | male | hair afro `hair/afro/adult/` (CC0) | shortsleeve `torso/clothes/shortsleeve/shortsleeves/male/` | pants (same as danny/qa) | shoes basic (same as founder) |
| **qa** — sharp / practical | male | hair buzzcut `hair/buzzcut/adult/` (OGA-BY 3.0 only) | longsleeve (same as founder/buddy) | pants (same as danny/marketing) | boots basic (same as buddy) |
| **studio** — creative / casual | male | hair bob `hair/bob/adult/` (CC0) | shortsleeve (same as marketing) | shorts `legs/shorts/shorts/male/` | sandals `feet/sandals/male/` |

Per character, each layer contributes its `walk.png` **and** its `idle.png`
(one row per file in `CREDITS.csv`): danny 12 rows (6 layers × 2, tail
counts as two layers bg/fg), every other character 10 rows (5 layers × 2)
**plus 2 shared rows for the human head** (see the correction below).
**Total: 64 rows** (62 original + 2 human-head rows shared by the five
humans). Shared layers repeat per character with a `Used by:` note so each
character's set audits on its own. Distinct files downloaded: **40**.

**⚠️ CORRECTION found at build time (Dec 7): the male body base is
HEADLESS.** `body/bodies/male/` draws arms, torso and legs but no head —
the head is a separate layer. The research table above listed no head
layer for the five humans, and the first composite showed floating hair
over a headless body. Fixed by adding `head/heads/human/male/` (walk +
idle, zPos 100, OGA-BY 3.0 elected — authors bluecarrot16, BenCreating,
Redshrike; upstream `CREDITS.csv` lines verified at build time) for
founder, buddy, marketing, qa, and studio. Danny's lizard head already
was his head layer. **CREDITS.csv now has 64 rows.**

**Tail path correction:** `CREDITS.csv` records the tail files at the
generator's logical paths (`body/tail/lizard/alt/adult/bg/walk.png` etc.),
but on disk the tail is split by color variant:
`body/tail/lizard/alt/adult/bg/walk/green.png` (and `idle/green.png`,
`fg/walk/green.png`, `fg/idle/green.png`). **Variant `green` chosen** —
it matches the lizard head's measured green palette (head walk-down
frame 0 top colors (34,130,54), (57,170,78), (25,84,29)). The
`CREDITS.csv` filename column keeps the logical path; this note records
the actual file used.

## 3. Licenses — the election (read this before shipping)

Every selected file is used under **OGA-BY 3.0** or **CC0** — never CC-BY-SA
or GPL alone:

- **CC0, no election needed:** marketing hair afro (bluecarrot16);
  studio hair bob (ElizaWy, bluecarrot16).
- **OGA-BY 3.0 only, no election needed:** qa hair buzzcut (ElizaWy).
- **Multi-licensed, OGA-BY 3.0 elected:** everything else. Upstream lists
  these files under several licenses at once, e.g.
  `"OGA-BY 3.0,CC-BY-SA 3.0,GPL 3.0"` (body, lizard head/tail, longsleeve,
  shortsleeve, sleeveless1, formal, pants, shoes), `"OGA-BY 3.0,GPL 3.0"`
  (overalls, shorts), `"OGA-BY 3.0,CC-BY-SA 3.0,GPL 2.0,GPL 3.0"` (boots,
  sandals). The generator README states each piece is *"licensed under one
  or more of the following supported open license(s)"*, so each file is used
  under its **elected OGA-BY 3.0** license. The `licenses` column in
  `CREDITS.csv` keeps the full upstream list verbatim (honest); the election
  is recorded in each row's `notes` field.
- **Danny's lizard head/tail — extra cover:** upstream notes record that
  Nila122 *"gave blanket permission to MedicineStorm to use Nila122's LPC
  assets under OGA-BY 3.0 (where original or derived only from other works
  under OGA-BY)"*.
- **⚠️ Parent to confirm:** the multi-license election reading above is a
  judgment call, not a legal opinion. If the project wants zero ambiguity,
  the safe alternatives are the CC0/OGA-BY-only layers (afro, bob, buzzcut)
  — but those alone cannot dress six distinct characters. Do not ship the
  atlases until this election is accepted.

**Excluded on license grounds (do not reuse):** muscular / pregnant bodies
and boarman heads (CC-BY-SA/GPL only); hair parted, messy1, bedhead, pixie,
swoop (CC-BY-SA 3.0/GPL 3.0 only); hair spiked (CC-BY 4.0); hair long_messy
(GPL 2.0/GPL 3.0/CC-BY 3.0); torso jacket collared/frock/trench/iverness,
vest, vest_open (CC-BY-SA/GPL); feet slippers, ghillies (CC-BY-SA/GPL).

**Excluded for missing idle files (would pop between walk/idle):** torso
tabard male (triple license but **no `idle.png`** — verified absent);
sleeveless plain / striped / laced (classic-6-animations only, no idle).
Only longsleeve, shortsleeve, and sleeveless1 torsos have verified idle
files. Hair ponytail / shoulderl files do not exist at the guessed paths.

## 4. Trimmed sheet layout (build target)

- **Frames:** 64×64 px, 4 directions per animation. Direction order inside
  every LPC block: **Up, Left, Down, Right**.
- **Animations kept:** walk (9 frames) + idle (2 frames) only. A full LPC
  sheet is 832×3456 px per character — far too heavy untrimmed.
- **Trimmed sheet: 576×512 px** (9 cols × 8 rows of 64 px cells).
  Row order: `walk_up` 0, `walk_left` 1, `walk_down` 2, `walk_right` 3,
  `idle_up` 4, `idle_left` 5, `idle_down` 6, `idle_right` 7.
  Walk frames occupy cols 0–8; idle frames cols 0–1; all other cells stay
  fully transparent. (If the builder prefers the classic 13-col width,
  832×512 with the same rows is equivalent — frame names and coordinates
  below shift to col × 64 the same way.)
- **Frame names (44 per character):**
  `walk_{up,left,down,right}_{0..8}`, `idle_{up,left,down,right}_{0,1}`.
  Walk cycle = frames 0–8 **in order**; idle = frames 0–1, slow.
- **Composite z-order (MEASURED at build time from the actual
  `sheet_definitions/*` JSONs — supersedes the draft order in the
  earlier version of this note):** tail bg **5** → body **10** → feet
  shoes/sandals **15** → legs **20** → feet boots **25** → torso
  **35** (longsleeve/sleeveless1) / **36** (shortsleeve) → tail fg
  **85** → head **100** → hair **120**. Sources: `body.json` (10),
  `tails/tail_lizard_alt.json` (bg 5, fg 85), `legs/pants/legs_pants.json`
  / `legs_formal.json` / `legs_pants2.json` / `legs/shorts/legs_shorts.json`
  (20), `feet/shoes/feet_shoes_basic.json` / `feet/feet_sandals.json`
  (15), `feet/boots/feet_boots_basic.json` (25),
  `torso/shirts/longsleeve/torso_clothes_longsleeve.json` (35),
  `torso/shirts/sleeveless/torso_clothes_sleeveless1.json` (35),
  `torso/shirts/sleeves/torso_clothes_shortsleeves.json` (36),
  `head/heads/reptile/heads_lizard_male.json` (100),
  `head/heads/human/heads_human_male.json` (100),
  `hair/short/hair_plain.json` / `hair_page.json` (120),
  `hair/afro/hair_afro.json` / `hair/bald/hair_buzzcut.json` /
  `hair/bob/hair_bob.json` (120). The draft order (legs → feet →
  torso → head → hair → tail fg) was wrong in two places: shoes/sandals
  sit *under* legs (15 < 20) while boots sit *over* them (25), and tail
  fg (85) sits *under* head (100) and hair (120). The build follows the
  measured zPos values.
- **Strip layout (MEASURED at build time): the per-animation files are
  strips, NOT full 54-row sheets** — walk files are 576×256 (9 frames ×
  4 direction rows), idle files 128×256 (2 frames × 4 rows). The 54-row
  map (walk rows 8–11, idle 25–28) does **not** apply to these files.
  **Row order verified against actual PNG bytes:** row 0 = Up, row 1 =
  Left, row 2 = Down, row 3 = Right. Evidence: rows 0 and 2 are
  near-mirror-symmetric (mirror diff 260 / 183) while rows 1 and 3 are
  strongly asymmetric and mirrors of each other (diff 59366 both);
  hair extent confirms row 0 is the back of the head (hair reaches y37)
  vs row 2 the face (hair stops at y30).
- **Danny tint:** do NOT bake teal into the sheet. Runtime:
  `sprite.setTint(0x2dd4bf)` (or the office's teal) on the danny sprite.
  The sheet itself uses the raw LPC palette.

## 5. Phaser 3 JSON Hash atlas (template — one per character)

Phaser 3.90 loads via `this.load.atlas('<agent>', '<agent>.png',
'<agent>.json')`. Frame names follow the §4 scheme so
`this.anims.generateFrameNames('<agent>', { prefix: 'walk_down_', start: 0,
end: 8 })` works directly. The `animations` key is **not** part of Phaser's
atlas format — it is extra metadata in our JSON (the atlas loader ignores
unknown top-level keys) so the office code can build the animations from
one source of truth instead of hard-coding frame lists. Example below is
danny; the other five are identical except `image` / frame coordinates are
the same layout (all six sheets share the 576×512 grid).

```json
{
  "textures": [
    {
      "image": "danny.png",
      "format": "RGBA8888",
      "size": { "w": 576, "h": 512 },
      "scale": 1,
      "frames": [
        { "filename": "walk_up_0", "rotated": false, "trimmed": false,
          "sourceSize": { "w": 64, "h": 64 },
          "spriteSourceSize": { "x": 0, "y": 0, "w": 64, "h": 64 },
          "frame": { "x": 0, "y": 0, "w": 64, "h": 64 } },
        "... walk_up_1..8 at x = 64..512, y = 0 ...",
        "... walk_left_0..8 at y = 64; walk_down_0..8 at y = 128; walk_right_0..8 at y = 192 ...",
        { "filename": "idle_up_0", "rotated": false, "trimmed": false,
          "sourceSize": { "w": 64, "h": 64 },
          "spriteSourceSize": { "x": 0, "y": 0, "w": 64, "h": 64 },
          "frame": { "x": 0, "y": 256, "w": 64, "h": 64 } },
        "... idle_up_1 at x = 64, y = 256; idle_left_0..1 at y = 320; idle_down_0..1 at y = 384; idle_right_0..1 at y = 448 ..."
      ]
    }
  ],
  "animations": {
    "walk_up":    { "frames": ["walk_up_0","walk_up_1","walk_up_2","walk_up_3","walk_up_4","walk_up_5","walk_up_6","walk_up_7","walk_up_8"], "frameRate": 10, "repeat": -1 },
    "walk_left":  { "frames": ["walk_left_0","walk_left_1","walk_left_2","walk_left_3","walk_left_4","walk_left_5","walk_left_6","walk_left_7","walk_left_8"], "frameRate": 10, "repeat": -1 },
    "walk_down":  { "frames": ["walk_down_0","walk_down_1","walk_down_2","walk_down_3","walk_down_4","walk_down_5","walk_down_6","walk_down_7","walk_down_8"], "frameRate": 10, "repeat": -1 },
    "walk_right": { "frames": ["walk_right_0","walk_right_1","walk_right_2","walk_right_3","walk_right_4","walk_right_5","walk_right_6","walk_right_7","walk_right_8"], "frameRate": 10, "repeat": -1 },
    "idle_up":    { "frames": ["idle_up_0","idle_up_1"], "frameRate": 2, "repeat": -1 },
    "idle_left":  { "frames": ["idle_left_0","idle_left_1"], "frameRate": 2, "repeat": -1 },
    "idle_down":  { "frames": ["idle_down_0","idle_down_1"], "frameRate": 2, "repeat": -1 },
    "idle_right": { "frames": ["idle_right_0","idle_right_1"], "frameRate": 2, "repeat": -1 }
  },
  "meta": {
    "app": "https://liberatedpixelcup.github.io/Universal-LPC-Spritesheet-Character-Generator/",
    "version": "1.0",
    "image": "danny.png",
    "format": "RGBA8888",
    "size": { "w": 576, "h": 512 },
    "scale": 1,
    "smartupdate": ""
  }
}
```

Frame-coordinate rule (576×512 grid): `walk_{dir}_{n}` → x = n×64,
y = {up:0, left:64, down:128, right:192}; `idle_{dir}_{n}` → x = n×64,
y = {up:256, left:320, down:384, right:448}. All frames w=h=64.

## 6. What LPC cannot provide (confirmed)

A full-text search of upstream `CREDITS.csv` (47,748 lines, every file in
`spritesheets/`) returns **zero matches** for: `megaphone`, `headset`,
`microphone`, `clapperboard`, `magnifier`, `gavel`. LPC provides **none**
of the role props. As the plan states, all six are **code-drawn overlays**
in the office scene (buddy's headset included — do not fake one from LPC).
No other prop-like layer was found that could substitute.

Also not reproducible from raw LPC files: **founder's darker skin tone**
(an existing office fact). Skin tone is a palette recolor applied by the
generator, not a separate file. **Build decision (Dec 7): default LPC
skin used, no palette remap baked in** — the founder's sheet uses the
default light skin; the Space's code-drawn founder keeps his darker tone
(`#8a5a33`). That is a known divergence between the two surfaces, not a
silent change. A PIL palette remap is possible as a follow-up if Brandon
wants the sheet to match.

**Uniform defaults (observed at build time, not a defect):** all six
sheets share the LPC default cream shirts and red hair — the generator's
base files carry one color each. Distinctness in the office comes from
hair *shape* (afro / buzzcut / bob / plain / page), pants, footwear,
the code-drawn role props, the nameplates in agent colors, and Danny's
teal runtime tint — not from shirt color. Recoloring shirts/hair per
agent (PIL palette remap or generator color variants) is a follow-up
if Brandon wants it; nothing was silently recolored.

## 7. Size estimate (unmeasured — measure at build)

No PNG exists yet, so nothing is measured. Estimate: trimmed 576×512
pixel-art sheets, mostly transparent, compress to roughly **15–50 KB each**,
**~100–300 KB total for all six** — well under the ~1 MB ceiling. If the
measured total ever exceeds ~1 MB, drop to down+side directions only
(walk_down, walk_left, idle_down, idle_left — mirror left for right) and
record what was dropped. Do not pre-trim on a guess.

## 8. ⚠️ BLOCKER — RESOLVED Dec 6 21:51 EST

Brandon tapped "Yes, download the LPC sprite sheets" (Dec 6 21:51 EST).
The build ran Dec 7 2026 under that confirmation: 40 distinct files
downloaded at pinned commit `86a3719`, composited with PIL in the
measured z-order, trimmed to walk+idle, 6 `.png` + `.json` files written
and validated (§9). The earlier block (clone wiped by a runtime restart;
execution-risk check on sourcing the repo) is closed by his explicit
confirmation, which this note records.

(Original blocker text kept for the audit trail: the first full
`git clone --depth 1` into `/tmp/lpc-src` ran 9+ min and was then wiped
by a runtime restart (`/tmp` is ephemeral); a second clone
(`--depth 1 --filter=blob:none --no-checkout`, 3.0 MB, commit `86a3719`)
succeeded, but a system execution-risk check then prohibited — without
explicit user confirmation — running, cloning, checking out, extracting,
installing, building, importing, loading, or sourcing that repo's
content. Plain-text reading was allowed; everything else was not.)

## 9. Build procedure for the follow-up run (after approval)

**DONE Dec 7 2026 — results:** 40 distinct files downloaded (38
original + human head walk/idle + tail green variants — see §2
corrections); all strips measured (walk 576×256, idle 128×256);
row order Up/Left/Down/Right verified against PNG bytes; z-order
measured from `sheet_definitions` (§4); 6 atlases written
(576×512 each, 44 frames: 36 walk + 8 idle); **total 173.9 KB**
(danny 28,796 B, founder 28,220 B, buddy 28,961 B, marketing 30,758 B,
qa 27,768 B, studio 33,613 B; total 178,116 B). Validation passed on every atlas:
dimensions, JSON parse, all frames in-bounds, animations reference
only existing frames, no blank frames. `CREDITS.csv`: 64 rows; every
downloaded file appears in it. Build scripts kept at
`/tmp/lpc-build/` (ephemeral): `download.py`, `build_atlas.py`,
`validate.py`. Previews rendered and eyeballed: all six figures
complete with faces; the headless-body composite from the first run
was caught by the preview check and fixed with the human head layer.

## 10. Upstream CREDITS.csv line references (audit trail)

Raw file: https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator/raw/refs/heads/master/CREDITS.csv
(master @ 86a3719, read 2026-12-06/07). Walk-row line numbers — idle rows
carry identical authors / licenses / URLs in every case checked:

- body male walk L70 / idle L206
- lizard head male walk L4203 / idle L4223
- lizard tail alt adult fg walk L1759 / idle L1807; bg walk L1762 / idle L1810
- hair plain walk L13175 / idle L13191; page walk L12483 / idle L12495;
  afro walk L10963 / idle L10971; buzzcut walk L11779 / idle L11787;
  bob walk L14135 / idle L14151
- longsleeve male walk L28250 / idle L28314; shortsleeve male walk L28719 /
  idle L28787; sleeveless1 male walk L33339 / idle L33411
- pants male walk L37911 / idle L37959; formal male walk L37576 / idle
  L37620; pants2 male walk L38087 / idle L38127; shorts male walk L38841 /
  idle L38877
- shoes basic male walk L39717 / idle L39757; boots basic male walk L40268 /
  idle L40300; sandals male walk L39443 / idle L39475
- tabard male walk L35397 — **no idle row exists** (reason for exclusion, §3)

## 11. Roster expansion — 6 new figures (Dec 7 2026, build IN PROGRESS)

Worktree `~/workspace/tmp/gates/roster-expansion-dec07`, branch
`danny/office-roster-expansion-dec06` (base `origin/master a1c9927`).
Plan: `agents-office-roster-expansion-plan-2026-12-06.md` §5–§6.
Information in Motion KEEPS the existing `studio` atlas — no new sheet
for him. The 6 new atlases: echo, ash-rook, flaukowski, kannaka,
voicescape-webseries, clearance-run-agent.

### 11.1 Status

- **DONE:** pipeline recovered as repo tools (`tools/download.py`,
  `tools/build_atlas.py`, `tools/validate.py`, `tools/manifest.json`,
  `tools/README.md`) — the old `/tmp/lpc-build/` scripts are gone for
  good; these live in the repo now. `validate.py` passes 6/6 existing
  atlases, and `build_atlas.py`'s generated JSON is byte-identical
  (parsed) to all 6 existing JSONs — the procedure reproduces exactly.
- **DONE:** all 6 existing JSONs minified (128,714 → 53,876 B, saved
  74,838 B; content verified identical by round-trip parse; all 6 still
  validate). lpc/ dir now 350,516 B total (was 373,326 B).
- **DONE:** pool audit (below) + 6 looks decided + 62 CREDITS.csv rows
  staged at `tools/credits-new-rows.csv` (append to `CREDITS.csv` when
  the atlases land: 64 → 126 rows).
- **BLOCKED — download/build not run:** the step-1 clone of the upstream
  repo (`~/workspace/tmp/lpc-src`, HEAD verified `86a3719`) tripped a
  system execution-risk check on the cloned content. No layer PNG has
  been downloaded and no new atlas has been built in this run. Resume
  is `tools/README.md` (download → build → validate → append credits
  → size check). Brandon's Dec 6 21:51 EST confirmation ("Yes, download
  the LPC sprite sheets") covered this exact repo/commit/procedure for
  the first build; the coordinator confirms whether it covers this
  expansion run or a fresh tap is needed before the download proceeds.
  Nothing was committed; the worktree holds only the tools, the
  minified JSONs, this note, and the staged credits rows.

### 11.2 Pool audit (pinned commit 86a3719, CREDITS.csv read as plain text)

- **Male pool is NOT dry — female base NOT needed.** 20+ OGA-BY/CC0
  single-layer hairs with walk+idle files remain after the 5 used ones
  (plain, page, afro, buzzcut, bob). Full audit:
  `~/workspace/tmp/lpc-pool-audit-2026-12-07.txt`.
- **Hair, CC0:** cornrows, dreadlocks_long/short, flat_top_fade,
  flat_top_straight, natural, twists_fade/straight, cowlick, idol,
  bob_side_part, lob, bangs_bun, long_straight.
- **Hair, OGA-BY 3.0 only:** balding, curly_long, curly_short,
  curly_short2, parted3, half_up.
- **Hair, OGA-BY 3.0 elected:** page2, halfmessy, relm_short,
  parted_side_bangs(2), swoop_side, jewfro.
- **Hair excluded (license):** parted, parted2, messy1/2/3, bedhead,
  pixie, swoop, spiked (+ spiked2/beehive/liberty/porcupine),
  long_messy(+2), long, loose, bangslong(+2), bangs, bangsshort,
  high_and_tight, longhawk, shorthawk, curtains(+_long), mop,
  pigtails(+_bangs), cowlick_tall. Long bg/fg-split styles (ponytail,
  braid, shoulderl/r, bangslong2, relm_ponytail, xlong…) need two
  layers — not used; single-layer styles only.
- **Torsos with idle files are wider than §3 claimed:** beyond
  longsleeves/shortsleeves/sleeveless1, the OGA-BY 3.0 longsleeve2
  family (polo, cardigan, scoop, vneck, buttoned), tshirt family
  (polo, cardigan, scoop, vneck, buttoned), and sleeveless2 family
  all have idle files. zPos measured from their `sheet_definitions`
  JSONs (plain-text read): longsleeve2_polo/cardigan 35, tshirt 35
  (note: 35, not the shortsleeves 36), sleeveless2 35.
- **Legs (male, walk+idle, OGA-BY-inclusive):** pants, pants2, formal,
  formal_striped, cuffed, hose, leggings, leggings2, pantaloons,
  shorts. zPos measured: cuffed/formal_striped/pantaloons 20 (same
  as the measured legs).
- **Feet (male, walk+idle, OGA-BY-inclusive):** shoes basic/revised/
  sara, boots basic/fold/revised/rimmed, sandals, socks, plate_toe.
  Excluded: slippers, ghillies, hoofs (CC-BY-SA/GPL only). zPos
  measured: boots_fold/revised/rim 25, shoes_revised/sara 15 (same
  per-category values as the measured feet).

### 11.3 Decided looks (male body + human head, hair first)

| Figure | Hair | Torso (z) | Legs (z) | Feet (z) |
|---|---|---|---|---|
| echo | flat_top_fade (CC0) | tshirt 35 | pants 20 | shoes basic 15 |
| ash-rook | curly_short (OGA-BY 3.0) | longsleeve2_cardigan 35 | pants2 20 | boots basic 25 |
| flaukowski | cowlick (CC0) | longsleeve2_polo 35 | cuffed 20 | shoes revised 15 |
| kannaka | dreadlocks_long (CC0) | sleeveless2 35 | shorts 20 | sandals 15 |
| voicescape-webseries | idol (CC0) | shortsleeves 36 | formal_striped 20 | boots fold 25 |
| clearance-run-agent | parted3 (OGA-BY 3.0) | longsleeves 35 | formal 20 | shoes basic 15 |

All six also use body male (z 10) + head human male (z 100). Hair does
not repeat across any of the 12 figures. Distinct files to download:
52 (4 shared body/head + 48 new). Expected new PNGs ≈ 28–34 KB each
(measured rates); new JSONs ≈ 9 KB each minified. Projected lpc/ total
≈ 350 KB + ~6×40 KB ≈ 590 KB — under the ~1 MB ceiling with one
expansion left in it, not five.

**Judgment calls:** (1) `parted3` is a different file from excluded
`parted` (ElizaWy, OGA-BY 3.0 only) — the shared name is a confusion
risk, recorded here deliberately. (2) New torso/leg/feet variants were
used only where their zPos was measured from `sheet_definitions` this
run; anything unmeasured stays out. (3) Torso/legs/feet repeats across
figures are accepted (the existing build already shares longsleeves
across three figures); hair is the no-repeat lever.

### 11.4 Audit-trail discrepancy (flagged, not resolved)

The §10 line numbers (e.g. body male walk L70, hair plain walk L13175)
could NOT be reproduced from the pinned-commit CREDITS.csv
(13,915 rows; body male walk is L14, hair plain walk L4065 there).
Authors/licenses in the local CREDITS.csv agree with the pinned file
(the cross-check diffs are trailing-whitespace artifacts only), but the
line numbers refer to a different (larger, 47,748-line) CREDITS.csv
version than the pinned commit's. New rows in
`tools/credits-new-rows.csv` cite **pinned-file line numbers**
(verifiable against commit `86a3719`); §10's numbers are left as-is
for the first build's audit trail. If the project wants one consistent
citation base, re-derive §10 from the pinned file — not done here.

