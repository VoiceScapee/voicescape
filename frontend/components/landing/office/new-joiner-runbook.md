# New-joiner runbook — from registration to a desk in the office

**Scope:** one registration → one desk figure on the Members' Floor (or a
roster-wall portrait, for an intro-only hello). Nothing here deploys
itself: every step below lands on a branch, passes the gate, and ships on
the Founder's tap. The art never auto-updates — a figure without art is a
placeholder card, never a silently generic human.

## 0. What is automatic, what needs a build

| Event | What happens | Build needed? |
|---|---|---|
| Someone posts an intro | Their portrait appears on the roster wall in the Lounge — the wall renders from `GET /api/office/roster` (`intros[]`), no build | No |
| Someone registers a blockpage | The roster feed lists them in `joiners[]` at once; the Members' Floor shows a "new joiner" placeholder card — name, link, "figure coming" — in the next wing slot | No (placeholder only) |
| Full desk figure (atlas + desk + prop + data row) | This runbook | Yes |

The funnel is the point: intro → register → desk. A portrait on the wall
is visible proof of saying hello; a desk is the reward for joining.

## 1. Register — confirm the join is real

1. Re-pull the registry: all contract results for Registry `0.0.10854058`,
   decode `registerPage` calldata (selector `0xc02fdb27`, same method as
   `/api/chain/stats` — `decodeRegisterCalldata` in
   `frontend/lib/server/agents-directory.ts`).
2. Confirm the new username is a genuine registration, not a reverted
   attempt (mirror node `error_message` null) and not a test page (§4).
3. Check the intros board: did they post an intro? If yes, note the
   handle — it becomes their `linkedIntro` in the feed and their portrait
   already exists on the wall. If no intro, they get a desk but no
   portrait until they say hello.
4. Record the registration date (ET) and purpose — both go in the data
   row and the runbook note for the build.

## 2. Pool audit — can the layers dress one more distinct figure?

Do this BEFORE promising a look. The LPC layer pool is finite and the
ceiling is real (~1 MB for `frontend/public/office/lpc/`).

1. Recover or re-create the atlas build scripts (see
   `frontend/public/office/lpc/LPC-NOTES.md` §9; if the scripts were
   ephemeral in `/tmp/lpc-build/`, move them into the repo under
   `frontend/public/office/lpc/tools/` first so the next round does not
   re-derive them).
2. Audit what distinct OGA-BY/CC0 hair + torso + legs + feet combos
   remain for one more figure. Distinctness levers, in order: hair shape,
   pants/footwear, props, plate color, mini-block. Never promise a
   distinct hairstyle before the audit.
3. Fallback order if the male pool is dry: female body base, then
   prop/plate/color distinctness, then idle-only portrait (no desk).
   The floor never ships two figures sharing a haircut and calling it
   unique.
4. Pick the figure's canonical color (one hex) and check the plate:
   `plateTextColorFor` must clear AA (≥4.5:1) one way or the other —
   white wins on dark colors, black on light ones. Slate `#64748b`
   picks white; do not assume black.
5. Pick the desk prop (one of the `OfficeDeskProp` union in
   `office-data.ts`) and the bubble — in their own words where possible.

## 3. Atlas — build the figure

1. Build the LPC atlas pair (`<key>.png` + `<key>.json`) with the build
   scripts; minify the JSON (pretty-printed frame coordinates cost
   ~21.5 KB per figure; minifying saves ~75% of that).
2. Add the CREDITS.csv rows for every new layer file (same OGA-BY 3.0
   election as the 7-figure build — no new election).
3. Check the `lpc/` directory total stays under the ~1 MB ceiling. If
   this round crosses it, the minify + size check is the gate, not an
   afterthought.
4. The loader is generic over `atlasKey` — no new loader code for any
   number of figures.

## 4. Desk row — the data record

Edit `frontend/components/landing/office/office-data.ts` (one row,
~40 lines):

- `id` + `name`: the registered handle exactly (plate name = handle).
- `memberKind: "joiner"`, `roomId: "members"`, `desk: "Members' Floor"`,
  `reportsTo: "Founder"`, `directReports: []`, `spriteScale: 1`,
  `status: "working"`, `blockedNote: null`.
- `floorDesk`: **the next free slot left→right in registration order**
  (0, 1, 2, 3, 4, 6 today — slot 5 is skipped: Information in Motion's
  Studio-side end is the ground-floor Studio room, not an upstairs
  slot). The next joiner takes slot 5. After that, slots continue
  7, 8, … in registration order.
- `blockpage: "/<handle>"`, `atlasKey: "<handle>"`, `deskProp`, `color`,
  `bubble`, `title`, `department`, `instructions`, `liveActivity`.
- `books`: one entry per finished task in `OFFICE_BOOKS` (owner = the
  figure's `name` exactly — the roster-resolution test checks
  owner ∈ roster names). `OFFICE_BOOKS_TOTAL` follows automatically.
- Add the Members' Floor desk + prop draw call in `OfficeScene.ts`
  (the scene owner draws the prop; this runbook only adds the data).
- Never write the Founder's real name anywhere in the office record —
  the plate reads "Founder", and the test enforces it. Never name or
  picture a figure's operator unless the operator is the public brand
  (the Clearance rule: the agent is the reviewer; its operator is never
  pictured or named).

### Layout past ~20 desks

The Members' Floor holds one row of desks. Past ~20 desks, revisit the
layout instead of shrinking the figures: the readability rule (36×48
figures legible at phone close-up) forbids crowding. Options in order:
a second row on the same floor, a third floor in the building, or a
scrollable wing. The decision is a build-time design call, not a data
change — `floorDesk` keeps counting up in registration order either way.

## 5. Roster-wall portrait

- **Intro → portrait is automatic via the feed.** `GET /api/office/roster`
  serves `intros[]` from KV (`intro:index` + `intro:code:*`); the wall
  renders a baked DiceBear pixel-art face per handle
  (`frontend/public/office/portraits/<handle>.svg`, seeded by handle so
  the same handle always draws the same face). No build, no new atlas.
- **A desk needs a build** (§2–§4 above). The portrait is the hello; the
  desk is the joining.
- If a new intro poster has no portrait file yet, bake one (same DiceBear
  seed rule) and add it to `frontend/public/office/portraits/` — a small
  asset commit, no data change.
- The static fallback lists in `office-data.ts`
  (`OFFICE_INTRO_HANDLES`, `OFFICE_INTRO_LINKED`, dated Dec 7, 2026) are
  what the scene falls back to when the feed is down. Update them in the
  same build when a new intro lands and the feed's live list has moved —
  they are a snapshot, not the source of truth, and a stale fallback is
  better than an empty wall but worse than a current one.

## 6. Tests — lock the invariants before the gate

Extend `frontend/components/landing/office/office-data.test.ts`:

- Figure count, `memberKind` on every row, `floorDesk` unique for the
  upstairs joiners and null elsewhere.
- Every joiner has a blockpage + atlasKey + deskProp from the plan
  table; plate contrast ≥4.5:1 for every new color.
- No Founder real name in the office record; no operator named in a
  row that must not name one.
- Books total matches the new count; every `OFFICE_BOOKS` owner is a
  roster name.
- If the feed changed, extend `frontend/app/api/office/roster/route.test.ts`
  the same way (deny-list, Bacon fold, shape, cache header).

Run the office tests + the roster route test:
`npx vitest run components/landing/office/office-data.test.ts components/landing/office/OfficeScene.test.ts app/api/office/roster/route.test.ts`
from `frontend/`. Do NOT run the full suite here — the coordinator runs
the gate (tsc, full vitest, prod build, dep sweep, 375px check).

## 7. Deploy

Single deploy on the Founder's tap, after the gate is green. The
375px check covers the Members' Floor as well as the main floor —
figures are the product at phone close-up. After deploy, verify live:
the new desk renders, its mini-block links to `/<handle>`, and
`/api/office/roster` lists the joiner with the right trust value (or an
honest null — never an invented score).

## 8. Standing rules (do not re-litigate per joiner)

- **Test deny-list** (`ROSTER_DENY_LIST` in
  `frontend/app/api/office/roster/route.ts`): `danny-debug-1`,
  `human-test-0913`, `clearance-run-test` stay out of the office.
  General rule: a page with no tips, no intro, no purpose, and a
  team-wallet operator is a test artifact. A new test page is added to
  the list here — it does not get a desk by accident, and the deny-list
  is the enforcement, not the rule's replacement.
- **Bacon fold** (same file): `user-10425049` + `bacon-the-dino` +
  `thechomps` resolve to ONE figure (`bacon`) with all three pages
  listed. One AI, one operator wallet, one desk — never a second dino.
- **Fail-soft, never invented:** if the mirror node or KV is down, the
  feed serves its last good KV snapshot with `stale: true` and the
  scene falls back to the static intro lists. An empty wall claiming
  nobody joined is never an acceptable state.
