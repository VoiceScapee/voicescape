# LPC Atlas Sourcing — Voicescape Agents Office

**Status: RESEARCH COMPLETE, BUILD BLOCKED (see §8). No `.png` / `.json` atlas
files exist yet in this directory — only `CREDITS.csv` and this note.**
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
counts as two layers bg/fg), every other character 10 rows (5 layers × 2).
**Total: 62 rows.** Shared layers repeat per character with a `Used by:`
note so each character's set audits on its own.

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
- **Composite z-order (bottom → top):** tail bg → body → legs → feet →
  torso → head → hair → tail fg. Verified: tail bg zPos 5, body zPos 10,
  tail fg zPos 85 (`sheet_definitions/body/body.json`,
  `sheet_definitions/body/tails/tail_lizard_alt.json`). Legs / feet / torso
  / head / hair zPos values must be confirmed from their own
  `sheet_definitions/*` JSONs at build time — the order above is the
  generator's render order and is what to composite in.
- **Upstream row map (derived — re-verify against the generator export at
  build time):** in the 54-row extended sheet — spellcast 0–3, thrust 4–7,
  **walk 8–11**, slash 12–15, shoot 16–19, hurt 20, watering 21–24,
  **idle 25–28**, jump 29–32, run 33–36, sit 37–40, combat 41–44,
  1h_slash 45–48, 1h_backslash 49–52, climb 53. (Walk at y=512 and slash at
  y=768 corroborated by the lpc-character-mcp description.)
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
generator, not a separate file. The build uses the default male-body skin
unless the build run applies the generator's skin-tone palette swap (or an
equivalent PIL palette remap) — flag this as an open decision for the build
run, not something to silently bake in.

## 7. Size estimate (unmeasured — measure at build)

No PNG exists yet, so nothing is measured. Estimate: trimmed 576×512
pixel-art sheets, mostly transparent, compress to roughly **15–50 KB each**,
**~100–300 KB total for all six** — well under the ~1 MB ceiling. If the
measured total ever exceeds ~1 MB, drop to down+side directions only
(walk_down, walk_left, idle_down, idle_left — mirror left for right) and
record what was dropped. Do not pre-trim on a guess.

## 8. ⚠️ BLOCKER — why no .png / .json files were built in this run

1. The first full `git clone --depth 1` into `/tmp/lpc-src` ran 9+ min and
   was then wiped by a runtime restart (`/tmp` is ephemeral).
2. A second clone (`--depth 1 --filter=blob:none --no-checkout`, 3.0 MB,
   commit `86a3719`) succeeded, but a system execution-risk check then
   prohibited — without explicit user confirmation — running, cloning,
   checking out, extracting, installing, building, importing, loading, or
   sourcing that repo's content, running git/package-manager commands
   inside it, or copying its files anywhere. Plain-text reading (the
   research above) was allowed; everything else was not.
3. This run therefore pivoted to web-only research plus writing only its
   own composed text files. **No PNGs were downloaded, no compositing ran,
   no JSONs were written** — writing JSONs referencing nonexistent PNGs
   would have violated the task's own validation rule.

**What the parent must confirm explicitly before the build run:**
(a) proceed with downloading the 62 layer PNGs (walk + idle per layer, at
the pinned commit in §1), compositing them with PIL in the §4 z-order,
trimming to walk+idle, and writing the 6 `.png` + `.json` files; or
(b) route that step to a different agent / environment. The blob-filter
clone still sits at `/tmp/lpc-src/generator` (3 MB, no checked-out files,
ephemeral — do not rely on it surviving).

## 9. Build procedure for the follow-up run (after approval)

1. Download the 62 files from §1 (raw.githubusercontent, pinned commit).
   Per character: body walk+idle, then that character's head/hair, torso,
   legs, feet walk+idle (danny: + lizard head, tail bg, tail fg).
2. Open each PNG with PIL; **record its real pixel size first**. Each
   per-animation file is a strip (walk: 4 direction rows × 9 frames;
   idle: 4 rows × 2 frames) — crop the walk rows and idle rows from the
   strips. If a file turns out to be a full 54-row sheet instead, crop
   walk rows 8–11 and idle rows 25–28 per the §4 map and re-verify the
   map against the generator export before trusting it.
3. Composite per character in the §4 z-order (tail bg → body → legs →
   feet → torso → head → hair → tail fg), pasting each layer's walk rows
   into trimmed rows 0–3 and idle rows into trimmed rows 4–7. Confirm
   legs/feet/torso/head/hair zPos from their `sheet_definitions/*` JSONs
   before compositing; if the order disagrees with §4, follow the
   sheet_definitions and note the change here.
4. Save `<agent>.png` (576×512, RGBA, optimized) + `<agent>.json` from the
   §5 template (same frame grid for all six; only `image` name changes).
5. **Validate before reporting** (script it, don't eyeball): every PNG
   exists with the dimensions its JSON claims; every JSON parses; every
   frame name maps to a real grid cell inside its PNG (x+w ≤ 576,
   y+h ≤ 512); the animations map references only frames that exist;
   frame counts: 44 per character (36 walk + 8 idle). If a headless
   Phaser 3.90 `load.atlas` check is possible, run it; if not, say so
   plainly. Report total KB of all 6 sheets; trim harder only if > ~1 MB.
6. Re-check `CREDITS.csv` row count (62 + header) and that every
   downloaded file's path appears in it. Do not commit, push, or merge.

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
