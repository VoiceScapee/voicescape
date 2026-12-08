# Help Desk Hall — rework risks when the intros-plan build lands

Branch: `danny/helpdesk-hall-dec07` (commit `d3ad2ae`), built against
origin/master `42dd3bf` + the intros-plan spec
(`~/workspace/tmp/intros-plan-2026-12-07.md`). Merge order, approved by
Brandon Dec 7 2026: **intros-plan → Hall → skins' /intros surface**.

The Hall already implements intros-plan §1.3 (desk floor rooms/search),
§3 (example-prompt chips) and §4 (partner labels → conversation strip).
When the intros-plan build lands first, its versions of those three
pieces must be DROPPED at rebase in favor of the Hall's — they are the
same features, built once here. Everything else merges normally.

## File-by-file

| File | Hall's change | Intros-plan overlap | Rebase action |
|---|---|---|---|
| `frontend/components/PeerPicker.tsx` | Full rewrite: group rooms (first open, rest collapsed), live counts, search, `onDesksLoaded`, `SHOW_ALL_DESKS_EVENT` listener | §1.3 group filter + search | **Drop intros-plan's version; keep Hall's.** The two cannot coexist — same component, same feature. |
| `frontend/lib/peer-picker.ts` | Added `SHOW_ALL_DESKS_EVENT` + pure `filterPeersByQuery(peers, query)` | Possibly its own filter helper | Merge, don't overwrite: keep both helpers if names differ; if intros-plan adds a same-named helper, keep the Hall's (tests cover it). |
| `frontend/public/runtime/ui.js` | Chips (§3, 6 prompts verbatim), key card → `<details>` drawer, `renderANodes` → conversation-only strip + "Show all desks…" row, `.ns-chips`/`.ns-chip`/drawer/show-all CSS | §3 chips, §4 partner labels | **Drop intros-plan's chips + partner-label changes; keep Hall's.** The Hall's chip list is the intros-plan §3 list verbatim. The key drawer is Hall-only — no conflict. |
| `frontend/app/intros/page.tsx` | Hall mounts in place of the old assistant section; claim card → compact strip below the Hall; Go further + board untouched | §1 filter pills (board section), §5 claim milestone, §6 tip note | Should apply cleanly — different regions of the same file. If intros-plan moved the assistant section or the claim card, resolve by hand: Hall's order is lede → Go further → Hall → claim strip → board. |
| `frontend/public/site-actions.js` | Added `HANDOFF_RECEIPT_EVENT` + `notifyReceiptRecorded`, called from both receipt-save paths (dedupe branch excluded) | §5 milestone (`linked_at` + KV index + `/api/activity/recent`) | No collision expected — different functions, different feature. |
| `frontend/components/HelpDeskHall.tsx` | New file | None | No collision. |
| `frontend/components/PeerPicker.test.tsx` | Floor tests (rooms, counts, search) + Hall-mount assertions | Its own picker tests | Reconcile by hand if both touch the same describe blocks. |
| `frontend/components/HelpDeskHall.test.tsx` | New file | None | No collision. |
| `frontend/public/tests/agentified.test.mjs` | Keycard assertions → drawer copy; assistant-section test reads the Hall; new `testHelpDeskHall` | Possibly its own assertions | Reconcile by hand if it edits the same test methods. |

## Shared files with the skins build (no Hall overlap)

- `frontend/components/IntroCard.tsx` — skins visual treatment only; Hall doesn't touch it.
- `frontend/app/intros/page.tsx` — skins' home placement is home-only; its /intros surface comes after the Hall.

## Deliberate deviations from the plan (documented, not accidents)

1. **Strip before floor, not floor before strip.** The "In this
   conversation" strip renders inside the composed desk app's agents
   panel (`#agent-app`), which the Hall must not restructure — so on
   phones the order is composer → strip → floor. The "Show all desks…"
   row bridges the two.
2. **No lazy load for the Hall.** The desk must boot promptly; the
   section renders with the page.
3. **Room header `aria-controls` ids are sanitized** (`desk-room-verifiers-checkers`):
   group labels carry spaces and `&`, which would split the attribute
   into several ids.

## Hard constraints held

No pre-consent fetch (floor fetches only on mount, as before; strip
labels come only from consented fetches); wallet sign-in and payouts
untouched; no escrow/custody; no new endpoints or crons; no ranking
(search filters only, manifest order kept); "let the desk decide"
still the default; no hub-instruction rewording; no new model call
shape; every UI claim traces to verified-live or in-code facts
(79 desks live count, 15s timeout from `REMOTE_FETCH_TIMEOUT_MS`).
The wallet sign-in bug is out of scope and still open.
