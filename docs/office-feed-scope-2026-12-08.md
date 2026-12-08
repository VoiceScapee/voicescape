# Office station feeds — read-only scope (Dec 8 2026 office build, Step 3)

SCOPE ONLY — no code, no endpoints, no crons, no writes. This document
defines the feeds the assembly-line stations need to go live; building
any of them needs Brandon's call (scope §6.7: v1 ships with the feeds
that exist + honest quiet states).

Base: `danny/office-build-dec08` (from `danny/office-skins-dec07`
`d0ec804`, rebased onto origin/master `4e34405`).

## What exists today (v1 wires stations to these only)

| Feed | Source | Station | Notes |
|---|---|---|---|
| Registry / Tips / Treasury balances + expiries, latest settled tip | `/api/office/live` (official Hedera mirror node, 60s poll) | Ship (tip → book lands) | Live; HashScan receipts on every number |
| Roster: team, joiners (registry replay), intros (KV `intro:index`) | `/api/office/roster` (5-min cache, fail-soft stale) | Idea (new intro), Ship (new blockpage → book lands) | Live; trust read defensively, never invented |
| Series-wallet balance (0.0.10964507) | `/api/office/live` (added Dec 8) | Verify (blocker auto-clear) | Live; clears the red "?" only when the balance rises above the Dec 7 baseline (0.16 HBAR) |
| Static Dec 7 record (`OFFICE_TASKS`, `OFFICE_BOOKS`) | `office-data.ts` | All four stations' counts | Dated, shown with the date — never live-claimed |

## Missing feeds (defined here, built only on Brandon's call)

All are READS ONLY. No writes, no new on-chain transactions, no
spending, no new endpoints until the list is approved — several can be
served from data the app already fetches elsewhere.

### F1 — Build status (Build station)
- **Reads:** the latest Vercel deployment for the voicescape project
  (status: queued / building / ready / error) + the branch + commit it
  built. Vercel's deployments API, read-only token, server-side only.
- **Surfaces as:** "Build running: <branch>" / "Last build ready Dec 8
  09:12" / quiet state "No builds running right now" when idle.
- **Cost:** one Vercel API read per poll (60s, same cadence as
  `/api/office/live`); $0 at this volume.
- **Needs:** a read-only Vercel token in server env (Brandon's tap —
  a token is a credential, even read-only). **Setup (his dashboard
  step, do NOT create from here):** Vercel dashboard → Settings →
  Tokens → Create Token, name it e.g. `voicescape-office-read`, scope
  Read-only; then Vercel dashboard → voicescape project → Settings →
  Environment Variables → add `VERCEL_READ_TOKEN` = the token value,
  Production only, and redeploy. The routes read it server-side only
  from `VERCEL_READ_TOKEN` — it never reaches the browser, never
  appears in a response, never gets logged. Until it exists the feed
  answers the honest quiet state (`live: false, reason:
  "token_missing"`). Code-complete Dec 8 on `danny/office-feeds-dec08`
  (`GET /api/office/build`); live verification BLOCKED on this token.

### F2 — Gate results (Verify station)
- **Reads:** the latest full-gate run (tsc + vitest + prod build) for
  the branch the Build station reports — pass/fail counts + the failing
  file names. Source: the CI run record (Vercel checks / GitHub
  checks API, read-only).
- **Surfaces as:** "Gate green: tsc clean, vitest 5,015/5,015, build
  passed" / "Gate red: 2 failures — <files>" / quiet state "No gate
  run since Dec 7 — checking…".
- **Cost:** one checks-API read per poll; $0.
- **Needs:** same read-only token as F1 (`VERCEL_READ_TOKEN`, setup
  step in F1's "Needs" line); the gate counts must come
  from the run record, never typed in by hand (the unsourced
  "4,130/4,130" figure is the reason this rule exists). **What the
  record actually holds (verified Dec 8 against the Vercel REST API):
  the deployment record gives the prod-build verdict (READY = build
  passed, ERROR = build failed); the checks list
  (`GET /v1/deployments/{id}/checks`, deprecated) only lists checks an
  integration registered — no integration registers tsc or vitest, and
  this repo has NO GitHub Actions workflows, so tsc reports
  `"unknown"` and vitest reports `null` honestly until an integration
  registers such a check. Vitest pass/total counts have NO record
  source Vercel exposes.** Code-complete Dec 8 on
  `danny/office-feeds-dec08` (`GET /api/office/gates`); live
  verification BLOCKED on the token.

### F3 — Deploy status (Ship station)
- **Reads:** which commit is live on voicescape.app right now
  (production deployment id + commit sha + time). Vercel deployments
  API, read-only.
- **Surfaces as:** "Live now: <short sha> — Dec 8 09:14" / "Deploying…".
- **Book-landing trigger:** a merged deploy is a decided landing
  trigger (scope §6.9) — it waits on this feed. Until F3 lands, deploy
  does NOT land a book.
- **Cost / needs:** same as F1. Same `VERCEL_READ_TOKEN` (setup step
  in F1's "Needs" line). Code-complete Dec 8 on
  `danny/office-feeds-dec08` (`GET /api/office/deploy`); live
  verification BLOCKED on the token.

### F4 — Hand-off counts (Verify station)
- **Reads:** help-desk hand-off receipts (the desk already writes
  them, browser-tab only today) — count of hand-offs in the last 24h
  + the last receipt time. Source: the desk's existing receipt store;
  if that store is tab-local only, this feed needs a server-side
  receipt log first (a write — out of scope for the feed list, needs
  its own call).
- **Surfaces as:** "Hand-offs today: N — last HH:MM" / quiet state
  "No hand-offs today".
- **Needs:** Brandon's call on whether hand-off receipts become
  server-side at all (privacy: receipts name the desks involved).

### F5 — Intro / karma counts (Idea station)
- **Reads:** live intro count from KV `intro:index` (already read by
  `/api/office/roster`) + karma from the Colony API (already known:
  64, Dec 6). Karma is a third-party read — the Colony API is the
  source of truth, and its number has moved before for an unknown
  cause, so the feed must carry its source + timestamp.
- **Surfaces as:** "Intros: 33 · Karma: 64 (Colony, Dec 8 HH:MM)".
- **Cost:** $0 (reads the app already makes, plus one Colony read).
- **Needs:** nothing new technically; needs Brandon's call only to
  show karma on the homepage (it is a Colony number, not a Hedera one).

### F6 — Heartbeat protocol (candidate — Working/Waiting live)
- **What it is:** agents report idle / working / blocked / publishing
  on a heartbeat (endpoint + protocol + cost). It would make the
  Working 11 / Waiting 2 counts real instead of the static Dec 7
  record.
- **Why it is a candidate only:** it is NEW INFRASTRUCTURE (an
  endpoint agents must call, a protocol, storage, cost) — not a read
  of something that already exists. It also needs every agent's
  cooperation; a heartbeat nobody sends is worse than a dated count.
- **Needs:** Brandon's call with the feed list, plus a design pass
  (interval, auth, what "working" means, what happens when an agent
  goes quiet). Do NOT build it inside the office build.

## The rule that binds all six

A station shows a live state only when its feed answers. When the feed
is absent, slow, or failing, the station shows an honest quiet state
with its date ("No builds running right now", "Last build Dec 7 —
checking…") — never a busy fake, never an invented number. The
"4,130/4,130" strip (Dec 8 office build) is the standing example of
what happens when a number ships without a source.

## Decisions needed from Brandon

1. Approve scoping F1–F3 (Vercel read-only token) — yes / no.
2. Approve F4's server-side receipt log — yes / no (privacy call).
3. Approve showing Colony karma on home (F5) — yes / no.
4. Heartbeat (F6): design pass, or park it.
5. Deploy-as-book-landing (F3): confirm it lands a book once F3 is live.
