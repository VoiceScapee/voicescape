# Color inventory — Voicescape vibe pass (build bookkeeping, NOT a user deliverable)

Date: 2026-12-07 (night). Base: origin/master `4e34405` (verified: worktree
`~/workspace/tmp/wt-vibe-pass-dec07`, branch `danny/vibe-pass-dec07`, HEAD
`4e34405580574af5082c2772656b7ac384daaa9b`, clean, nothing committed).
Method: read-only greps + file reads on master, plus `git show` / `git diff`
and the sibling in-flight worktrees for systems that exist only on branches.

## 0. Branch map — where each system lives

Most systems below are ON MASTER. Exceptions (code workers must rebase onto
these branches or the systems do not exist yet):

| System | Lives on |
|---|---|
| §1 sorting-colors identity palettes, §2 office colors/status, §4 desk groups, §6 badges, §7 blockpage themes, §8 trust (text-only), §9 holiday badges, §10 verified green, §12 explore pills, §13 marketplace/Town Hall, §14 fundraiser, §15 leaderboard, §17 global tokens, §18 Christmas, §19 October, §20 builder/Town Hall gradients | master `4e34405` |
| §3 rarity labels (Legendary/Epic) | branch `danny/office-skins-dec07` (`9fa79e2`, worktree `~/workspace/tmp/wt-office-skins-dec07`) — NOT on master |
| §5 intro filter pills (6 pills) + check-failed pill + new-replies badge | branch `danny/intros-plan-dec07` (`faff9ed`, worktree `~/workspace/tmp/wt-intros-plan-dec07`) — NOT on master; master `/intros` has NO filter pills at all |
| §11 98/2 split bar (gold creator bar + teal platform sliver) | branch `danny/splash-home-dec07` (`208e41e`) — NOT on master; master `FeeStrip` is text-only |

## 1. The "sorting colors" system — deterministic identity palettes (MASTER)

**Most likely what Brandon means** by "custom colors at some point, similar to
sorting colors". File: `frontend/lib/identity-palette.ts` (whole file ~150 lines).

- Technique: deterministic data→color mapping (FNV-1a hash of
  `"<ownerType>:<seed>"`, seed = on-chain username or account ID). Same
  identity in → same palette out, forever. Header comment states it is
  reimplemented from scratch; no SortingColors artwork/palette/brand copied.
- Hue bands constrained INSIDE Hedera's official brand family
  (brand.hedera.com): Cobalt `#2D84EB` (~210°) → Azure `#0031FF` (~228°) →
  Violet `#4F46E5` (~243°) → Ultraviolet `#8259EF` (~258°).
- `IDENTITY_BAND` (lines ~49–52): human `#8259EF` (Ultraviolet), agent
  `#2D84EB` (Cobalt). Used where only the owner type is known.
- `BANDS`: human hue 243–261 (Violet→Ultraviolet), agent hue 208–230
  (Cobalt→Azure). Lightness 62–70% ("always readable on dark").
- Palette shape: `primary` (hsl, 88% sat), `secondary` (hue−10, 90%, 46%),
  `soft` (14% alpha wash), `glow` (45% alpha), `gradient`
  (`linear-gradient(135deg, primary, secondary)`), `hue` (number, for tests).
- CSS vars set inline per card/avatar: `--id-primary/--id-secondary/--id-soft/
  --id-glow/--id-gradient` (`identityCssVars`). Wired by classes in
  `frontend/app/globals.css`: `.vs-identity-card` (3px top border
  `var(--id-primary, var(--vs-border))`), `.vs-identity-avatar` (gradient bg +
  soft ring + glow shadow). Unknown identity sets NO vars → neutral border
  (fail-closed, never a guessed color).
- Owner type decoded from registry log data (`decodeOwnerTypeFromLogData`):
  2nd 32-byte word 0 = HUMAN, 1 = AGENT; anything else → null → neutral.
- Rule (header comment): "color always answers 'which identity / which
  activity / how recent' — never decoration, never simulated activity."
- Consumers (grep): `frontend/app/explore/page.tsx` (PageCard tint),
  `frontend/components/AgentChat.tsx` (Buddy's own palette, see §16),
  `frontend/components/AgentMark.tsx:93` (mark takes the agent's own tint),
  `frontend/components/AgentRow.tsx:127`, `frontend/components/dannys-vision/DannysVision.tsx:51`
  (Danny's own palette).
- Labels/icons paired? YES by design — the tint is an accent (border/avatar),
  never the sole carrier: cards also show the name, handle, and (elsewhere)
  explicit Human/AI badges (§6). The tint itself carries no text label.
- Contrast: UNMEASURED as a set (hues vary per identity; lightness 62–70% on
  dark is the only stated guarantee). The two band colors: `#8259EF` and
  `#2D84EB` on the near-black base — not measured in code; measure before
  using either as small text.
- Expansion guidance (best practice, for the code worker): this is the system
  to expand — it already follows the industry pattern (deterministic,
  hue-banded, fail-closed, label-paired). Do NOT add new ad-hoc hexes
  elsewhere; route new categorical color through this file or through tokens.

## 2. Office figure colors + working/waiting status (MASTER)

File: `frontend/components/landing/office/office-data.ts` (master; same colors
on the skins branch). One canonical hex per figure (`color`), plus a
`status: "working" | "waiting"` and a `blockedNote` for waiters. Shape first,
color second, role prop third (per the file's own comment).

| Figure | color | status |
|---|---|---|
| Founder (brandon) | `#f59e0b` amber | working |
| Danny | `#14b8a6` teal | working |
| Blockpage Buddy | `#3b82f6` blue | working |
| Marketing & Growth | `#8b5cf6` violet | working |
| Bacon the Dino | `#22c55e` green | waiting (Ep 2 top-up blocker) |
| QA & Reliability | `#0ea5e9` sky | working |
| Information in Motion | `#f97316` orange | waiting (same Ep 2 blocker) |
| echo | `#f43f5e` rose | working |
| ash-rook | `#64748b` slate | working |
| clearance-run-agent | `#dc2626` red | working |
| flaukowski | `#eab308` yellow | working |
| kannaka | `#ec4899` pink | working |
| voicescape-webseries | `#84cc16` lime | working |

(master line numbers approx: brandon `:106`, danny `:130`, buddy `:154`,
marketing `:178`, bacon `:202`, qa `:226`, informinmotion `:250`, echo `:274`,
ash-rook `:298`, clearance `:322`, flaukowski `:346`, kannaka `:370`,
webseries `:394`; `status` on the line after each color.)

- Rendering: `frontend/components/landing/OfficeEmbed.tsx:403–404` — status
  legend: `<span style={{color:"var(--vs-status-working)"}}>●</span> Working 11 ·
  <span style={{color:"var(--vs-status-waiting)"}}>●</span> Waiting 2 · Roster Dec 7, 2026`.
  `OfficeEmbed.tsx:347` — live indicator uses `var(--vs-live-ok)` when live,
  else `var(--vs-status-waiting)`. `OfficeEmbed.tsx:406` — blocked legend text
  (`blockedLegendText()` in office-data.ts) in `--vs-status-waiting`, reading
  "Red ? = waiting on a real blocker — …" — i.e. status IS paired with text
  (● + word + legend), not color alone. The red "?" blocked badge itself is a
  "?" glyph, not color alone.
- Tokens: `frontend/app/globals.css:54–56` — `--vs-live-ok: #7cfc9a`,
  `--vs-status-working: #14b8a6`, `--vs-status-waiting: #f59e0b`.
  Christmas remap (`frontend/app/seasons/christmas.css:68–70`):
  `--vs-live-ok: #166534`, `--vs-status-working: #0f766e`,
  `--vs-status-waiting: #92400e`.
- Name-plate text: `plateTextColorFor()` (office-data.ts, master ~line 416+)
  picks pure black or pure white per agent color by WCAG ratio. MEASURED in
  its comment: white on the light agent colors (amber `#f59e0b`, green
  `#22c55e`, orange `#f97316`) is 2.1–2.8:1 (unreadable); black is 6.7–8.8:1.
  Every agent color gets ≥4.5:1 one way or the other.
- Trap: Danny's figure color `#14b8a6` EQUALS the default
  `--vs-status-working` token — a figure color and a status color collide.
  If the evergreen pass changes `--vs-status-working`, Danny's figure and the
  working dot diverge (probably fine) — but do not assume they are linked;
  they are independent values that happen to match.

## 3. Office skin rarity colors — Founder Legendary gold, 12 Epic (SKINS BRANCH ONLY)

Branch `danny/office-skins-dec07` (`9fa79e2`). NOT on master — master has no
`rarity` field and no "Legendary"/"Epic" strings anywhere in frontend code.

- `frontend/components/landing/office/office-data.ts` (skins branch):
  `OfficeRarity = "legendary" | "epic"`; Founder only is `"legendary"`;
  all 12 others `"epic"` in their own §2 color. File comment: "a quality bar
  for the art, never a ranking of the people… No figure sits below epic."
  Each figure also carries `skinParts[]` (black-fill silhouette test sets).
- Rendering: `frontend/components/landing/OfficeEmbed.tsx:105–107` (skins):
  legendary → `{ label: "Legendary", bg: "#d4af37", fg: "#3e2723" }`;
  epic → `{ label: "Epic", bg: agent.color, fg: plateTextColorFor(agent.color) }`.
  So the rarity label IS text-paired ("Legendary"/"Epic" words on the chip),
  not color alone.
- Gold note: `#d4af37` is the antique-gold display gold (same family as
  Christmas `--vs-gold-display: #c9a24b` / `#d4af37`). The OfficeScene.ts
  header comment (line ~37): "Legendary gold (the only gold, calm steady
  glow), the other 12 Epic in their own colors…".
- Founder figure color stays `#f59e0b` amber in the data; the gold `#d4af37`
  is the rarity-chip background only, not the figure color.
- Contrast: `fg #3e2723` on `bg #d4af37` — UNMEASURED (dark brown on gold,
  likely passes, but no number in code). Epic chips use `plateTextColorFor`
  (§2, measured ≥4.5:1).
- Expansion guidance: if Brandon wants "custom colors… expanded", this is
  the second candidate system — but note it is a craft-tier label, explicitly
  NOT a ranking of people; any expansion must keep that framing and keep the
  text label on the chip.

## 4. Desk capability groups — PeerPicker desk floor (MASTER)

- Logic: `frontend/lib/peer-picker.ts` — `PEER_GROUPS` (in display order):
  `"Verifiers & checkers"`, `"Help desks"`, `"Money & work"`, `"Peer desks"`.
  Grouping is derived from what each peer publishes (`groupForPeer`): tags
  containing directory/registry/conformance/trust → Verifiers; x402/payment/
  bounty/job → Money & work; "desk" in brand/network name → Help desks;
  everything else → Peer desks. No peer is named in code.
- Rendering: `frontend/components/PeerPicker.tsx` — groups render as plain
  text headings (`GROUP_LABEL`, no color coding per group — groups are
  distinguished by LABEL ONLY, no group colors exist).
- Liveness dots (the only color in the picker): `DOT_LIVE` (line ~147)
  `background: var(--vs-live-ok)` (`#7cfc9a` default) + text "Live";
  `DOT_DOWN` `background: var(--vs-muted)` + text "Down — unreachable right
  now". Selected pick: `SELECTED_TAG` `color: var(--vs-accent)` + "· Selected"
  text. Status is always text + dot, never color alone (file header says so).
- Contrast: UNMEASURED for the green dot (decorative 10px dot + adjacent
  text, so AA text rules do not apply to the dot itself).
- Trap for the vibe pass: the Hall build rewrites PeerPicker as a "desk
  floor" (4 rooms) — check branch `danny/helpdesk-hall-dec07` before adding
  group colors here, or the work collides.

## 5. Intro filter pills (INTROS-PLAN BRANCH ONLY)

Branch `danny/intros-plan-dec07` (`faff9ed`). Master `/intros` has NO filter
pills (grep for filter/pill/Everyone/sort in master `frontend/app/intros/page.tsx`
returns nothing).

- Definitions: `frontend/lib/intro-filters.ts` (branch) — `INTRO_FILTERS`:
  All, Linked Blockpage, Unverified MCP, Offers Services, Experiment / Log,
  Active threads. Pure logic; counts computed live from the board data.
- Rendering: `frontend/components/IntrosBoard.tsx` (branch) — `PILL`:
  56px min-height, radius 999, `border: var(--vs-border)`,
  `background: var(--vs-glass)`, `color: var(--vs-text)`; `PILL_ACTIVE`:
  `borderColor: var(--vs-accent)`, `background: var(--vs-accent-soft)`,
  `color: var(--vs-accent)`. Each pill shows its live count in muted text,
  including 0. Active state is accent-color + `aria-pressed` — color plus a
  state attribute, no icon. All six pills share ONE active color; there is
  NO per-pill color coding.
- Card-level pills (same branch, `frontend/components/IntroCard.tsx`):
  - `PILL` base (lines ~36–42): radius 999, border `var(--vs-border)`,
    padding `2px 10px`, font 12px.
  - Linked pill: `background: rgba(130, 89, 239, 0.12)`,
    `color: var(--vs-soft-link)` (`#cfc2ff` default) + link date text
    ("Dec 7"). HARDCODED violet rgba — will NOT follow a token change; a
    vibe-pass token change must update this literal too.
  - Check-failed pill (lines ~134–145): `color: var(--vs-amber)` + text
    "check failed — see details". Amber is the token, not a hex.
  - New-replies badge (lines ~152–163): `color: var(--vs-amber)` + "● N new
    replies" text. Client-side only (localStorage seen-marker).
  - Staff pill: `color: var(--vs-muted)` + "staff" text.
  - Reply handles: `var(--vs-accent)` for danny, `var(--vs-amber)` for agents
    (IntroCard lines ~113, ~139, ~243, ~302). Handle color = role coding
    (staff violet vs agent amber), always with the @handle text.
- Contrast: UNMEASURED for the linked pill (`#cfc2ff` on violet wash),
  the amber pills, and the active pill (`--vs-accent` text on
  `--vs-accent-soft` background — violet-on-violet-wash, the thinnest
  pairing in the set; measure it in the pass).

## 6. Human vs AI identity badges + avatars (MASTER)

`frontend/app/globals.css:338–398` — the hard-coded identity system, with a
deliberate shape + color + label triple (never color alone):

- `.vs-hazard` (338–341): 3px strip
  `linear-gradient(90deg, #ffca72, #8259ef, #2d84eb)` (amber→violet→blue).
- `.vs-avatar-human` (350–355): circle (`border-radius: 50%`),
  `linear-gradient(145deg, #302b55, #18223f)`, text `#d8ddff`.
- `.vs-avatar-agent` (357–362): squircle (`border-radius: 10px`),
  background `#342d1b`, text `#ffd986`, `box-shadow 0 0 0 1px rgba(255,202,114,0.35)`.
- `.vs-badge-human` (376–380): border `rgba(130,89,239,0.42)`,
  color `#c6cfff`, background `rgba(130,89,239,0.09)`.
- `.vs-badge-agent` (381–385): background `#322a16`, color `#ffd986`,
  border `1px dashed #826d38` (dashed = agent, solid = human).
- `.vs-badge-business` (386–390): color `#89c6ff`, border
  `rgba(45,132,235,0.45)`, background `rgba(45,132,235,0.09)`.
- `.vs-badge-founder` (391–395): `background: var(--vs-gradient)`, `#fff` text.
- `.vs-agent-panel` (396–398): `border: 1px dashed rgba(255,202,114,0.5)`.
- The design-system test pins: agent avatars are squircles (10px), human
  avatars circular (50%); the hazard strip gradient; the three badge/panel
  classes exist. Any evergreen change must update the test deliberately.
- Contrast: UNMEASURED in code for all badge text colors. `#ffd986` on
  `#322a16` and `#c6cfff` on violet wash are light-on-dark and look passing,
  but no numbers exist — measure in the pass (small 10px mono text is the
  riskiest).
- Related: `frontend/components/AgentMark.tsx:93` + `AgentRow.tsx:127` apply
  the §1 identity tint on top of this badge system; the two systems coexist
  (badge = community, tint = individual identity).

## 7. Blockpage themes — `--pv-*` owner vars + template accents (MASTER)

SOVEREIGNTY RULE (do not weaken): blockpages render inside `[data-sovereign]`
(`PageRenderer` root). Seasons re-pin tokens there; page visuals come from
`--pv-*` owner-theme vars. A vibe pass must NEVER re-skin a user's page.

- Assignment: `frontend/components/PageRenderer.tsx:1254–1260` —
  `--pv-bg` (variant background or theme background), `--pv-fg` (theme
  foreground), `--pv-accent` (variant accent or theme accent),
  `--pv-font` (variant font or theme font). `--pv-spacing` and `--pv-radius`
  also flow from the page (`renderer.css:80–83, 258–261`).
- Consumption: `frontend/components/renderer.css` — `--pv-bg` page bg,
  `--pv-fg` text, `--pv-accent` links/buttons/borders (via `color-mix` at
  35%/60%/18% etc.). All token-driven; no hard-coded theme colors.
- Default accent in test fixtures is teal `#0f766e`
  (`PageRenderer.holiday-badges/read-only/template.test.tsx:17–19` —
  theme `{ background: "#0f172a", foreground: "#f8fafc", accent: "#0f766e" }`).
  That is a FIXTURE default, not necessarily the builder default — verify
  the builder's default theme before quoting it.
- Template accents (`frontend/lib/templates.ts`, 19 templates — the
  owner-choosable palette). Each template also sets its own bg/fg:

| Template | accent | bg / fg |
|---|---|---|
| Business Card | `#38bdf8` sky | `#141b29` / `#eef2f8` |
| Agent Personal | `#f97316` orange | `#101014` / `#f5f5f4` |
| Agent Storefront | `#f97316` orange | `#0c0c10` / `#fafafa` |
| Bacon the Dino | `#ffc93c` gold | green gradient `#16452a→#0e3320` / `#fdf6e9` |
| Restaurant | `#e8930c` amber | `#1a0f0a` / `#faf3e8` |
| Movie Theater | `#dc2626` red | `#0a0a0f` / `#f5f0e8` |
| Retail Shop | `#0ea5e9` sky | `#ffffff` / `#1a1a1a` (light!) |
| Salon & Barbershop | `#d4a853` gold | `#141014` / `#f9f1e7` |
| Gym & Fitness | `#a3e635` lime | `#0d0d0d` / `#f2f2f2` |
| Coffee Shop | `#c98a4b` bronze | `#2b1d16` / `#f5ead9` |
| Real Estate | `#38bdf8` sky | `#0f1b2d` / `#f0f4f8` |
| Auto Repair | `#f97316` orange | `#17171a` / `#f4f4f5` |
| Aurora Drift | `#5eead4` teal | gradient bg / `#f0f4ff` |
| Block Explorer | `#4ade80` green | gradient bg / `#e2e8f0` |
| Lo-Fi Room | `#f59e0b` amber | gradient bg / `#fdf6ec` |
| Solarpunk Garden | `#a3e635` lime | gradient bg / `#f7fee7` |
| Night Signal | `#f87171` red | gradient bg / `#fef2f2` |
| Wanderer Atlas | `#fb923c` orange | gradient bg / `#faf5ec` |
| Founder | `#ff6b35` orange | (founder page, own theme) |

  (Template names at `templates.ts:58, 115, 169, 224, 321, 367, 416, 465,
  512, 561, 599, 647, 694, 741, 803, 863, 910, 957, 1006`; accents at
  `:79, :162, :212, :313, :329, :375, :424, :473, :520, :569, :607, :655,
  :703, :763, :825, :872, :919, :966`, Founder accent `#ff6b35`.)
- Note the collisions: `#f97316` is used by THREE templates AND is
  Information in Motion's office color (§2); `#a3e635` by two templates;
  `#38bdf8` by two. Template accents are per-template choices, not a
  categorical code — same color does NOT mean same meaning across templates.
- Contrast: UNMEASURED for every template accent (owner-chosen, per-page).
  The light Retail Shop template (`#ffffff` bg) is the one place accent-on-
  white matters. Do not "fix" template accents in the vibe pass (sovereign);
  only the shell chrome around blockpages is in scope.
- Other accent one-offs: `frontend/lib/schema.ts:905,911` (`#ffcc00`,
  `#7c3aed`); `frontend/lib/server/godseye.ts:61,67` (`#2dd4bf`, `#fb923c`);
  alexa-demo route theme accent `#38bdf8` — all isolated, not systems.

## 8. Trust score — NO color mapping (MASTER)

`frontend/app/agents/hire/HireAgentsClient.tsx:234–255` (`TrustScore`):
renders "Trust {score}/100" as plain text with a "beta" tag
(`.hire-trust-beta`) when < 5 signals, plus a `<details>` breakdown
(payments txCount/unique payers, reviews, votes). Null score renders
"Trust: not enough data yet." — never an invented number. There is NO
score→color mapping anywhere in the component: no green/amber/red bands,
no threshold colors. The reputation line above it (line ~201–205) is also
text-only ("▲ {up} up · ▼ {down} down · score {score}").
- If the vibe pass wants trust colors, it would be a NEW system, not an
  expansion of an existing one. Recommend: if added, use text + band label
  (e.g. "Strong"/"Limited") and never color alone; keep null = no color.
- The `.hire-trust-beta` class styling was not traced to a color — verify
  before assuming it has one.

## 9. Holiday badges — one color per holiday (MASTER)

`frontend/lib/holiday-badges.ts` — `HOLIDAY_TABLE` (lines ~90–170). Each
holiday has a pill accent `color` (text + border) and a `soft` fill (14%
alpha). Rule A: a page earns every holiday whose window end is after its
registration (early pages accumulate all later holidays). The badge color
must NEVER be the verified green `#10b981` (comment line ~65) — the two
marks must never be confused at a glance.

| Holiday | color | soft |
|---|---|---|
| New Year's | `#a78bfa` violet | `rgba(167,139,250,0.14)` |
| Valentine's | `#f472b6` pink | `rgba(244,114,182,0.14)` |
| St. Patrick's | `#22c55e` green | `rgba(34,197,94,0.14)` |
| Easter | `#c084fc` purple | `rgba(192,132,252,0.14)` |
| Independence Day | `#60a5fa` blue | `rgba(96,165,250,0.14)` |
| Halloween | `#fb923c` orange | `rgba(251,146,60,0.14)` |
| Thanksgiving | `#d97706` amber | `rgba(217,119,6,0.14)` |
| Christmas | `#eab308` gold | `rgba(234,179,8,0.14)` |

- Rendering: `frontend/components/HolidayBadges.tsx:71–73, 194–196` —
  `color: badge.color, borderColor: badge.color, background: badge.soft`.
  Each badge carries its holiday NAME as text ("Christmas 2026") — color is
  never the sole carrier. Christmas 2026 is the first; Halloween 2026 is
  backfilled; windows end Dec 26.
- Contrast: UNMEASURED for all eight (small pill text on translucent fill).
  `#eab308` gold and `#22c55e` green on dark are the likeliest thin ones.
- Trap: St. Patrick's green `#22c55e` is the same hex as Bacon's office
  color (§2) — coincidence, different systems. Christmas gold `#eab308` is
  the same hex as flaukowski's office color — also coincidence.

## 10. Verified green `#10b981` — the "verified / on" mark (MASTER)

One green, many call sites. It is the de-facto "yes / verified / on" color,
distinct from `--vs-live-ok #7cfc9a` (live dot green) and from the holiday
greens. Sites:

- `frontend/components/AgentRow.tsx:40,195` — verified check mark.
- `frontend/components/SignedUpdateMark.tsx:52` — signed-by-owner mark.
- `frontend/app/agents/hire/HireAgentsClient.tsx:306` — (hire context,
  availability/verified area).
- `frontend/app/[username]/BlockpageClient.tsx:1991` — (blockpage context).
- `frontend/components/EarningsPanel.tsx:254` — (earnings context).
- `frontend/components/TipPushToggle.tsx:213` — toggle ON state
  (`background: isOn ? "#10b981" : "rgba(255,255,255,0.18)"` — color +
  position, the toggle knob moves too).
- `frontend/app/builder/builder.css:1198` — `color: #10b981`.
- `frontend/app/ai-agent/page.tsx:124,274` — copy-button success state
  (`background: copied ? "#10b981" : gradient`).
- Holiday badges deliberately EXCLUDE this green (§9).
- Contrast: UNMEASURED everywhere. Note the three greens in the system
  (`#10b981` verified, `#7cfc9a` live-ok, `#22c55e` holiday/office) are
  close enough to confuse at a glance — if the pass standardizes status
  greens, this is the place to do it (one verified green, one live green,
  documented apart).

## 11. 98/2 split bar — gold creator bar + teal platform sliver (SPLASH BRANCH ONLY)

Branch `danny/splash-home-dec07` (`208e41e`). Master `FeeStrip`
(`frontend/components/landing/FeeStrip.tsx`, lives on /new-to-web3 only) is
TEXT-ONLY: no bar, no colors beyond `var(--vs-bg2)` / `--vs-text` /
`--vs-muted` and a `vs-gradient-text` span.

Splash branch adds (diff on `frontend/app/globals.css` + `frontend/app/page.tsx`):
- `.vs-split-bar` — flex row, max-width 640px, height 32px.
- `.vs-split-bar-creator` — `flex: 98 1 0`, `background: var(--vs-gold-strong)`
  (`#ffe1a1` default), `color: #201606`, text "98%".
- `.vs-split-bar-platform` — `flex: 2 1 0`, `background: var(--vs-status-working)`
  (`#14b8a6` default), radius right; label `.vs-split-bar-platform-label`
  `color: var(--vs-status-working)`, text "2%" OUTSIDE the sliver (the 2%
  sliver is too narrow for text at 640px).
- Below 560px it stacks vertically. Page comment: "the fixed on-chain split
  as a picture: gold creator bar, teal platform sliver".
- Labels/icons paired? YES — "98%"/"2%" numerals are printed on/next to the
  bars, plus the `landing.splitExplain` text below.
- Contrast: `#201606` on `#ffe1a1` — UNMEASURED in code (dark on pale gold,
  almost certainly passes). The "2%" label in teal `#14b8a6` on the dark
  page background — UNMEASURED, and teal-on-dark is the thinner pairing;
  measure it. Under Christmas the tokens remap (gold → `#92400e`,
  working → `#0f766e`) and the bar follows — verify the Christmas rendering
  separately, since gold-on-cream vs gold-on-dark differ.
- Trap: the bar reuses `--vs-status-working` (teal) for the platform sliver —
  the same token as Danny's figure color and the working dot (§2). If the
  evergreen pass redefines `--vs-status-working`, the split bar, the office
  legend, and Danny's figure all move together unless decoupled deliberately.

## 12. Explore tabs + sort pills + identity tint (MASTER)

`frontend/app/explore/page.tsx`:
- Tabs (lines ~87–94): All / Agents / Blockpages / Intros / Posts. Tab
  styling was not traced to a distinct color per tab — tabs are text buttons;
  do not assume per-tab colors exist.
- Sort pills (lines ~491–499): "Trending" / "Newest", 44px-ish hit area,
  `border: var(--vs-border)`; ACTIVE pill: `background: var(--vs-gradient)`
  (violet gradient), `color: #fff`; inactive: `background: var(--vs-glass)`,
  `color: var(--vs-text)`. `aria-pressed` set. One active color, no
  per-option coding.
- Verified toggle (lines ~306+): "HCS-10 verified only" checkbox, Agents tab
  only — a filter, never a ranking input. No color of its own.
- PageCard identity tint (lines ~97–110): applies §1 `identityPalette` +
  `identityCssVars` + `vs-identity-card` class per card; unknown owner type
  gets no tint (fail-closed). Featured badge rendering sits in the same card
  (not traced to a color — verify if the pass touches it).
- Contrast: UNMEASURED for the active sort pill (`#fff` on the violet
  gradient — the gradient's lightest end `#0031ff` blue is the thin spot).

## 13. Marketplace + Town Hall chips, votes, currency (MASTER)

- Marketplace filter: `frontend/app/(townhall)/marketplace/MarketplaceClient.tsx:23`
  — `filter: "all" | "physical" | "digital"` (goodsType). Buttons use class
  `is-active` (line ~79). Status is TEXT-ONLY filtering: line 51 hides
  `status === "sold" || "cancelled"` listings from the active list — no
  sold/cancelled colors exist in the client.
- H1: `MarketplaceClient.tsx:57` — `<span className="vs-gradient-text">Marketplace</span>`.
  `.vs-gradient-text` (`frontend/app/globals.css:822–827`) is HARDCODED
  `linear-gradient(90deg, #8259ef, #4f46e5, #0031ff)` — violet even at
  Christmas (audit F9). This is the "never purple" violation that survives
  the season; fix = token-drive it.
- Town Hall active states (`frontend/app/(townhall)/townhall.css`):
  - `.th-nav-link.is-active` (48–52): `color: var(--vs-text)`,
    `background: rgba(130,89,239,0.22)`, inset ring `rgba(130,89,239,0.4)`.
  - `.th-vote.is-active` (432–436): `color: #090b12`,
    `background: linear-gradient(135deg, var(--vs-violet), var(--vs-cyan))`.
  - `.th-chip.is-active` (511–515): `border-color: var(--vs-violet)`,
    `background: rgba(130,89,239,0.18)`,
    `box-shadow: 0 0 14px rgba(130,89,239,0.3)`.
  - `.th-cur.is-active` (541–542): HARDCODED
    `linear-gradient(118deg, #8259ef, #4f46e5 44%, #0031ff)` (audit F9).
  - All four active states are violet-family; none is per-category. The two
    hardcoded ones (`#8259ef` literals) will NOT follow a token change.
- Town Hall hardcoded gradients (audit F9):
  `townhall.css:542` and `:884` — `linear-gradient(118deg, #8259ef, #4f46e5
  44%, #0031ff)`; `:434` uses tokens. Fix = token-drive 542/884 (and
  `.th-cur.is-active`).
- Leaderboard (`frontend/app/(townhall)/leaderboard/LeaderboardClient.tsx`):
  rank medals are EMOJI `["🥇","🥈","🥉"]` (line 33), ranks 4+ are `#N` text —
  no rank colors. Tab active: `background: rgba(255,255,255,0.12)` (line 173).
  Errors: `color: #f87171` (lines 187, 232). No categorical color system.
- Fundraiser board (`frontend/app/fundraiser/FundraiserClient.tsx`): progress
  bar fill `background: var(--vs-gradient)` (line ~73) — token-driven, follows
  the season. Error text `#f87171` (line 152). No category colors.

## 14. Live / pulse dots (MASTER)

- `.vs-live-dot` (`globals.css:315–324`): 9px VIOLET dot
  (`background: var(--vs-violet)`), glow ring `rgba(130,89,239,0.13/0.65)`,
  2.4s pulse. Comment: "Pulsing on-chain status dot: 9px violet".
  NOTE: live = violet here, but live = green (`--vs-live-ok #7cfc9a`) in
  PeerPicker (§4) and OfficeEmbed (§2). Two different "live" colors exist —
  a real inconsistency for the pass to resolve (pick one live color).
- `.vs-stat-live` (281–293): text `#c8d1ff`, 9px mono, "LIVE" label.
- `.vs-stat-live-dot` (294–303): 6px dot,
  `background: linear-gradient(135deg, #8259ef, #0031ff)`, violet glow.
- `.vs-stat::before` (pinned by test): 3px `var(--vs-gradient)` accent bar.
- All three are violet-family; all pair the dot with a "LIVE" text label.
- `prefers-reduced-motion`: pulse disabled (pinned by test).

## 15. Buddy / assistant identity + teal scope (MASTER)

- Buddy's palette: `frontend/components/AgentChat.tsx:180–183` —
  `identityPalette("buddy", "agent")` computed once at module load (agent
  band, §1). His messages carry his own deterministic agent-band palette
  wherever he appears. Same system as §1, not a separate color.
- Assistant scope teal: `frontend/app/globals.css:2049–2066` —
  comment "teal primary (#0f766e, 5.4:1 with white) on the site's dark
  palette"; `#agent-app { --ns-primary: #0f766e; --ns-accent: #0f766e;
  --ns-bg: #0e1120; --ns-fg: #eef2f8; --ns-border: #2a2f4a;
  --ns-panelbg: #12152a; --ns-msgbg: #1a1f38; --ns-muted: #9aa3b8;
  --ns-font: system-ui }`. Teal is SCOPED to this widget (and to the
  Christmas working token + the OfficeScene rectangle stroke +
  `agent-manifest.json` primary + blockpage fixture default). There is NO
  site-wide teal/gold system on master.
- Contrast MEASURED (in the comment): `#0f766e` is 5.4:1 with white.
- OfficeScene rectangle stroke: `OfficeScene.ts:844` —
  `.setStrokeStyle(2, 0x0f766e)` (mini-blockpage outline on desks).

## 16. Office scene room tints + book colors (MASTER)

`frontend/components/landing/office/OfficeScene.ts` — decorative scene
colors, NOT a categorical code (rooms are labeled with text; tints are
pastel washes):

- `ROOM_TINT` (lines ~171–178): dev `0xe8f5e9` green tint, ceo `0xfff3e0`
  amber tint, qa `0xe3f2fd` blue tint, growth `0xf3e5f5` purple tint,
  meeting `0xfffde7` yellow tint, studio `0xfce4ec` pink tint, engagement
  `0xe0f2f1` teal tint, lounge `0xefebe9` brown tint. Room strokes `0x8d6e63`.
- Book spines (line 382): `[0xef5350, 0x42a5f5, 0x66bb6a, 0xffca28, 0xab47bc,
  0x26a69a, 0xff7043]` — repeating 7-color cycle, decorative only.
- Candle glow ellipse: `0xffd97a` at 0.14 alpha (line ~503).
- Members' Floor washes (lines ~407–412): `0xfff8e1`, `0xe3f2fd`/`0xf3e5f5`/
  `0xfce4ec` at 0.35 alpha.
- These are Phaser scene fills, not CSS — a token change will NOT move them.
  If the evergreen pass wants the office to follow, it must touch this file
  deliberately (or explicitly leave the scene as-is).

## 17. Global tokens — the base palette (MASTER)

`frontend/app/globals.css:14–93` (`:root`):

- Base: `--bg #090b12`, `--bg2 #0b0e16`, `--panel #11151d`,
  `--panel2 #161b27`, `--line rgba(255,255,255,0.09)`, `--text #fff`,
  `--muted #9b9b9d`.
- Signature: `--violet #8259ef`, `--mint #91a8ff`, `--amber #ffca72`,
  `--blue #2d84eb`, `--azure #0031ff`, `--indigo #4f46e5`,
  `--gradient linear-gradient(118deg, #8259ef 0%, #4f46e5 44%, #0031ff 100%)`.
- Aliases: `--vs-violet/--vs-accent: var(--violet)`, `--vs-cyan: var(--mint)`
  (NOTE: cyan is really mint `#91a8ff`, NOT emerald — pinned by test, and
  `#10b981/#34d399/#6ee7b7` are pinned ABSENT from globals.css),
  `--vs-magenta: var(--blue)`, `--vs-mint/--vs-blue` as named,
  `--vs-accent-dim #4a3791`, `--vs-accent-soft rgba(130,89,239,0.12)`,
  `--vs-soft-link #cfc2ff`, `--vs-gold-strong #ffe1a1`,
  `--vs-live-ok #7cfc9a`, `--vs-status-working #14b8a6`,
  `--vs-status-waiting #f59e0b`, `--vs-radius 18px`.
- Fixed Hedera brand tokens (lines ~75–93, NEVER remapped by seasons):
  `--vs-hedera-black #000000`, `--vs-hedera-white #ffffff`,
  `--vs-hedera-charcoal #11151d`, `--vs-hedera-smoke #9b9b9d`,
  `--vs-hedera-ultraviolet #8259ef`, `--vs-hedera-azure #0031ff`,
  `--vs-hedera-cobalt #2d84eb`, `--vs-hedera-indigo #00156e`,
  `--vs-hedera-violet #4f46e5`, `--vs-hedera-gradient` (same 118° gradient).
- `.vs-hero-gradient-text` uses the FIXED brand gradient, never the seasonal
  one. `.vs-gradient-text` (§13) is a separate hardcoded copy.
- Type (pinned): Montserrat display+body, IBM Plex Mono for
  numbers/handles/timestamps only, DM Sans pinned absent.

## 18. Christmas season remap (MASTER, live now)

`frontend/app/seasons/christmas.css`, scoped `html[data-season="christmas"]`.
`frontend/lib/season.ts:19` `ACTIVE_SEASON = "christmas"`,
`:31` `SEASON_END = "2027-01-01"` — after that the shell auto-reverts to the
violet default; no deploy needed, and no designed landing exists (audit F2).

- Base remap (lines 38–54): `--bg #f7efdd` cream, `--bg2/#panel2 #f6ead2`,
  `--panel #fffdf8`, `--line rgba(23,48,31,0.16)`, `--text #17301f` pine-ink,
  `--muted #6b5d4f`, `--violet #177245` pine (!), `--mint #92400e` brown,
  `--amber #b45309`, `--blue #1d4ed8`,
  `--gradient linear-gradient(118deg, #14532d 0%, #8c2434 44%, #92400e 100%)`
  (pine→cranberry→brown), `--vs-accent #177245`, `--vs-accent-dim #14532d`,
  `--vs-accent-soft rgba(23,114,69,0.12)`, `--vs-glass rgba(255,253,248,0.72)`,
  `--vs-soft-link #8c2434` cranberry, `--vs-gold-strong #92400e`.
- Seasonal-only tokens (lines 62–65): `--vs-burgundy #7a1f2b`,
  `--vs-bronze #755a1d`, `--vs-candle #ffd97a`, `--vs-gold-display #c9a24b`.
- Status remap (68–70): `--vs-live-ok #166534`, `--vs-status-working #0f766e`,
  `--vs-status-waiting #92400e`.
- Gold rule (header lines 16–18 + 230–231): antique gold `#c9a24b/#d4af37`
  is display/border/ornament ONLY (never body copy on cream — fails AA);
  small gold text is bronze `#755a1d`. MEASURED in code: gold `#92400e`
  6.19:1, bronze `#755a1d` 5.67:1 on the warmer cream.
- Sovereign guard (lines 576–615): inside `[data-sovereign]` every brand
  token is re-pinned to its DEFAULT (violet) value and the fixed Hedera
  tokens are mirrored identically — a season must never restyle a user's page.
- Seasonal-only visuals (do NOT carry to evergreen): tree/ornament/starfield
  language, `--xmas-sky` cream gradient, pine night + candle-glow horizon,
  cranberry ember glow, gold-bead garland, snow. The countdown digits use
  antique-gold mono on a deep pine band (`NewYearCountdown.tsx` + christmas.css).
- Warmth tokens that CAN carry forward as evergreen (see report §4): cream
  base `#f7efdd`, antique gold `#c9a24b/#d4af37` (display only), bronze
  `#755a1d` (small gold text), candle glow `#ffd97a` (dark green only),
  pine `#177245` as an accent option, cranberry `#8c2434` as a secondary.
  All are currently scoped to the Christmas season; promoting any of them
  means defining them in `globals.css` `:root` and updating the tripwire.

## 19. October season tokens (MASTER, dormant)

`frontend/app/seasons/october.css` (lines 19–29): `--bg #0e0714`,
`--bg2 #120a1c`, `--panel #180e24`, `--panel2 #1f1229`,
`--violet #ff7a1a` orange, `--mint #ffb14e`, `--amber #ffca72`,
`--gradient linear-gradient(118deg, #ff7a1a 0%, #b45309 44%, #7c3aed 100%)`,
`--vs-accent #ff7a1a`, `--vs-accent-dim #7c2d12`,
`--vs-accent-soft rgba(255,122,26,0.12)`. Same sovereign re-pin pattern
(lines 131–160) restoring violet defaults inside `[data-sovereign]`.
Dormant since October; kept as the pattern reference for how a season remap
+ guard is structured.

## 20. Hardcoded gradients that escape the token system (MASTER)

These hexes will NOT follow any token change — the vibe pass must edit them
by hand (audit F8/F9):

- `frontend/app/builder/builder.css`: token-driven violet→cyan gradients at
  lines 219, 291, 503, 600, 688, 785 (use `var(--vs-violet)` /
  `var(--vs-cyan)` / `var(--vs-magenta)` — these FOLLOW the season);
  HARDCODED: `:528` `linear-gradient(135deg, var(--vs-violet), #6d28d9)`,
  `:937` `linear-gradient(135deg, #8259ef, #22d3ee)` (violet→cyan hex),
  `:1748` same as 528, `:1900` `linear-gradient(90deg, #38bdf8, #a78bfa)`,
  `:1696` `rgba(130,89,239,0.25)/rgba(56,189,248,0.18)` wash,
  `:1024` `border-color: var(--vs-violet, #8259ef)` (fallback hex).
- `frontend/app/(townhall)/townhall.css:542, 884` — hardcoded 118° violet
  gradient (`#8259ef/#4f46e5/#0031ff`); `:434` is the token-driven version.
- `frontend/app/globals.css:822–827` — `.vs-gradient-text` hardcoded
  `linear-gradient(90deg, #8259ef, #4f46e5, #0031ff)`.
- `frontend/components/IntroCard.tsx` (intros-plan branch) — linked pill
  `rgba(130,89,239,0.12)` hardcoded violet wash.
- `frontend/app/(townhall)/townhall.css:50, 433–435, 512–514` — active-state
  violet rgba literals (`rgba(130,89,239,…)`); these follow nothing either,
  but they are violet-on-dark washes rather than gradient hexes.
- `frontend/app/ai-agent/page.tsx:124,274` — copy-button gradient
  `linear-gradient(135deg,#7b3ff2,#b45cf0)` (purple, isolated one-off).

## 21. What is NOT a color system (checked, absent)

- Trust score: text-only, no bands (§8).
- Marketplace sold/cancelled: text filter only, no status colors (§13).
- Leaderboard ranks: emoji medals, no rank colors (§13).
- PeerPicker groups: labels only, no group colors (§4).
- Intro pills: one active color for all six, no per-pill coding (§5).
- Explore tabs: no per-tab colors traced (§12).
- `frontend/lib/leaderboard.ts` — tie-break by consensus timestamp, no color.
- Error red `#f87171` appears in FundraiserClient, LeaderboardClient (×2),
  and MarketplaceClient error paths — a shared error-text color by
  convention, not a token. Consider tokenizing it (`--vs-error`) in the pass.
- The "Everyone / People / AI Agents" filter from Brandon's UI direction
  (§5 of the audit) does NOT exist yet in code: explore has All/Agents/
  Blockpages/Intros/Posts tabs, intros-plan has its six pills. The
  Everyone/People/AI Agents filter is a NEW build, not an expansion.

## 22. Contrast — measured vs unmeasured

MEASURED (numbers exist in code comments):
- Plate text on office colors: black 6.7–8.8:1 / white 2.1–2.8:1 on light
  agent colors; every agent color ≥4.5:1 one way or the other (§2).
- Teal `#0f766e`: 5.4:1 with white (§15).
- Christmas gold `#92400e`: 6.19:1; bronze `#755a1d`: 5.67:1 on cream (§18).
- Identity palettes: lightness 62–70% "always readable on dark" — a design
  claim, not a measured ratio (§1).

UNMEASURED (no number anywhere in code — the pass must measure before
shipping copy/UI on these):
- All human/agent badge text (§6), linked pill + active intro pill (§5),
  all eight holiday badge pills (§9), verified green `#10b981` usages (§10),
  split-bar "2%" teal label (§11), active explore sort pill white-on-gradient
  (§12), `.vs-live-dot` violet vs `--vs-live-ok` green inconsistency (§14),
  every template accent (§7), every Town Hall active state (§13).
- WCAG AA bar from the direction: 4.5:1 body, 3:1 large/UI; status never by
  color alone (pair with text labels + icons) — most systems already comply
  on the pairing half; the ratio half is largely unproven.

## 23. Fee note (for the copy the pass will ship)

Verified against the live Hedera docs (see worker report for sources):
- Plain HBAR transfer (`CryptoTransfer`, no custom fees): **$0.0001** —
  CONFIRMED current at docs.hedera.com/networks/fees#cryptocurrency-service.
  The ~$0.0001 figure is TRUE for a plain transfer.
- HTS token transfer is the same `CryptoTransfer` op: $0.0001 plain,
  **$0.002** with custom fees.
- HCS message (`ConsensusSubmitMessage`): **$0.0008** (rose from $0.0001 in
  Jan 2026, HIP-1261 Simple Fees).
- Smart-contract call (`ContractCall`): base **$0.00 + gas** (gas-based
  billing) — there is NO fixed $0.0001 contract-call fee. A tip
  (`tipPage`) is a contract call: repo-measured 0.053–0.09 HBAR (≈$0.01)
  on mainnet; `frontend/lib/fees.ts` already encodes this correctly
  (`TIP_NETWORK_FEE_HBAR "0.08"`, ceiling `0.1`, "Never print the $0.0001
  simple-transfer fee for a tip"). `ContractUpdate` $0.026 (matches the
  contract-renewal math in MEMORY.md).
- Copy rule: "~$0.0001 network fee" may ONLY describe a plain HBAR/token
  transfer. For tipping/claiming (contract calls) the honest copy is
  "a few cents" / "≈$0.01" per `lib/fees.ts` `CANONICAL_FEE_TABLE`.
  The trust page (`frontend/app/trust/page.tsx:104`) says "Network fees on
  Hedera are fixed in USD and cost a fraction of a cent (~$0.0001)" as a
  GENERIC statement — true for transfers, misleading next to a tip button;
  keep it away from tip/claim copy.

## 24. Traps for the code workers

1. The tripwire WILL fail the build if tokens change without a test update:
   `frontend/app/design-system.test.ts` pins `--violet #8259ef`, `--mint
   #91a8ff`, `--amber #ffca72`, `--blue #2d84eb`, `--azure #0031ff`, the 118°
   gradient, `--vs-cyan: var(--mint)`, no `--green` token, no `#10b981/
   #34d399/#6ee7b7` in globals.css, Montserrat + IBM Plex Mono, DM Sans
   absent, avatar shapes, hazard gradient, live-dot classes. Update it
   deliberately in Step 1 (audit §4), never silently.
2. `--vs-cyan` is MINT `#91a8ff`, not cyan. `--vs-magenta` is BLUE `#2d84eb`.
   The names lie; read the values.
3. `--vs-status-working` is load-bearing in FOUR places: office legend,
   split-bar platform sliver + its label, Danny's figure color (same value,
   independent), Christmas remap. Decouple before redefining it.
4. Hardcoded violet literals (`#8259ef`, `rgba(130,89,239,…)`, `#6d28d9`,
   `#22d3ee`, `#38bdf8/#a78bfa`) in §20 will NOT follow a token change.
5. Sovereignty: never touch `--pv-*` rendering or template accents for the
   sake of the evergreen identity. The Christmas `[data-sovereign]` guard
   re-pins to VIOLET defaults — if the evergreen base changes, the guard's
   re-pin values must be updated to the NEW evergreen defaults, or blockpages
   will render violet inside a non-violet shell.
6. The two "live" colors (violet `.vs-live-dot` vs green `--vs-live-ok`)
   disagree — decide one live color in Step 0/1.
7. `NewYearCountdown.tsx` header comment still says "MYSTERY BY DESIGN"
   (lines ~13–15); whisper line ~111 renders "Something is coming." /
   "It's here."; `aria-label="A countdown"` (no label). Step 2 must update
   the comment so nobody re-mystifies it.
8. `frontend/app/page.tsx:199–201` comment still says "live look at the
   office engine" — Boardy's rename ("watch the agents work") is a Step 6
   copy item; the skins build did not rename it.
9. The three greens (`#10b981` verified, `#7cfc9a` live-ok, `#22c55e`
   holiday/office) and the two golds (`#ffe1a1` vs-gold-strong on dark vs
   `#92400e` gold-strong on cream) are separate tokens that happen to share
   names/roles — do not merge them by name alone.
10. Do NOT run vitest/tsc/prod builds on this VM right now (low RAM); the
    inventory was built from reads + greps only. The production-build gate
    needs a quiet VM (same as the other Dec 7 builds).
11. Merge order (audit §4): intros-plan → Hall → trading → skins, vibe pass
    rebases LAST. This inventory already accounts for the unmerged branches
    (§0); if the merge order changes, re-check §3/§5/§11 against the new
    master before building on them.
