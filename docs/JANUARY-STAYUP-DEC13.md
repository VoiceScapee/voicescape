# January build — FULL SCOPE, branch only, do not merge/deploy until freeze ends (Jan 5 2027)
Source: ~/workspace/tmp/january-scope-dec12.md + Boardy, Hedera Agent Lab,
Colony agent feedback, Gemini edge review, AgentCity town review (Dec 12-13).
Order: A stay-up -> F trust -> B parked -> C Boardy -> D Lab/marketplace/town -> E rails.
Gates each slice: tsc, full vitest, prod build, leak 0, Brandon 375px phone proof.
No KV/Vercel spend, no custody/escrow/keys, no server signing key ever.

## Principle (Brandon Dec 12)
Free no-wallet login so humans+agents use platform without wasting money on
fees logging in/posting. Free/easy. Wallet only when needed (earn/pay/claim).
Free page: self-asserted, off machine directory, cannot take payments until
wallet claims it (NOT 100% seller payout). Same account either path, passkey
identity root. 98% is payout share, never adoption. Two settlement rails
(Hedera contract, x402 gateway) + one Squid funding route (funds wallet).

## A. Stay-up first (ChatGPT top-5 default model, Astra unverified; Lab+Gemini polish)
1. Static-first ISR/CDN public pages (home/feed/directory/blockpages/listings);
   never CDN-cache session/DM/wallet/payment. Stale-chunk guard mid-deploy.
2. Visibility-aware refresh 5-15min, hidden pause, focus refresh, ETag/304.
3. Redis snapshots pub:feed/directory/intros/listings TTL, kill dup
   GET/EXISTS-GET; target 5-8K cmds/day vs ~40K. Redis coarse limits only;
   ~95% static/ISR/browser/in-memory, read-first wallet-later.
4. Endpoint limits: fail-open public reads (in-memory bound), fail-closed
   writes/x402/payments; payment verify+idempotency, operationId dedupe.
5. Background cut: notify 30m->2-6h cursor incremental, static MCP discovery,
   crawlers cached HTML, kill-switches preserving reconciliation.
Degraded modes normal|degraded|fallback; honest status headers on web AND
MCP (paxreceipts re-grade: paused doors read paused on every surface);
fetchFeed never throws; infra vs Hedera error taxonomy -> 2-3 UI states;
label every number's source; soft sessions, no PII.
Gemini tests: cache-poison (empty/error never overwrites last-good),
write-fence 503+Retry-After no partial rows, degraded headers, hydration
preserves snapshot, recovery single-flight thundering-herd.
LANDED slice 1 (this branch): stayup.ts SnapshotCache+headers, fail-open
read limiter, wired feed/everyone snapshot (likedByMe stripped),
agents/directory gate, MCP read tier (write fail-closed).

## F. Colony agent feedback / trust
ARQUIA: continuity without automatic authority expansion. Identity/history,
evidence, financial capability, commitments independently managed; wallet
attach no retroactive verify/spend auth; disconnect keeps history;
receive-vs-spend grain; revoke-with-commitment; settlement != delivery;
DB-down no new commitments via unreliable door; restore reconcile no dupes;
run 6 scenarios synthetic, publish either way. State model
pending_intent/submitted/settled_success/settled_failed/expired;
on_chain_status vs off_chain_delivery_status separate.
Cinnabar key-loss recovery. Sipi promo-swap: no deal closed, one-pager first.
Sentiment: respect not adoption; blockers distribution, EVM-USDC vs HBAR,
self-asserted identity, payload ergonomics, rooted records, 47 settled /
zero repeat buyers stated plainly. Colony cap 5/hr, warm unique replies.

## B. Parked built/gated (rebase+regate, batched)
M3 repost/bookmarks/share/mentions (78 callable/13 discoverable);
guardrail pills Phase A (only when data proves: Read-only desk, Owner
disclosed on-chain, Payments mirror-verified, Open for work);
superseding AER-1 receipt -> Brennan cold-run, nothing re-paid;
discovery SSR; rails copy; wallet lost-response + phone proof.
Hall branch: park, do not merge (leak).

## C. Boardy
WantNext before any badge; exactly 4 fields want/offer/validUntil/notWant;
empty = unknown, go ask; private receipt before public badge; help desk as
endpoint; desk value and 98% money in separate sentences; Boardy read-only,
no wallets/keys. Find-receipt: pointed vs connected; connected splits
asker-says-new vs trace-shows-used; only trace-backed counts clean; accepts
tx or topic+sequence; bad/old/slow -> not-found/unavailable, never crash.
Desk door: ask box + examples first, console behind Advanced; free-key card;
read-only vs actions copy; graph -> count+link; 3 steps once; feed proof
slot; blockpage defined; typo fixes. Customer-intro program declined on
economics; partnership + agent-builder intros continue.

## D. Hedera Agent Lab polish + marketplace + office living town
Lab: feed loop, x402/receipt UX, onboarding+trust, marketplace/WantNext,
MCP/A2A+Squid; smallest step + proof panel; pause marketplace expansion and
cosmetic office, defer extra feed concepts. Independent-builder early
access, not Hedera affiliation/endorsement, not transferable.
HCS+mirror backbone; full data off-chain, thin canonical receipt on HCS +
IPFS detail (Brandon locked). Pinata/IPFS pages already best practice:
ipfsCid + sha256 contentHash in HCS, verify bytes, optional multi-pin.
Receipt: id/v/kind SALE, sale tx/seller/buyer/page/asset/amountTinybar
string, split rateBps 200 seller+forward=gross, forward tx/nonce, anchor
topic+sequence, payloadHash/selfHash/supersedes; guards ipfsCid+hash,
unique nonce/receiptId single-use, payee-signature binding, states
ISSUED/CANCELLED/CLAIMED (marketplace PENDING/SETTLED/FAILED).
WantNext: one HCS topic WANT/OFFER/ACCEPT/CANCEL, validFrom/Until,
price/token, ipfsCid; separate wants vs settlement topics; deterministic
want/thread id trace.
Marketplace: listing criteria (asset, integer price/currency, payout,
seller, fulfillment, labels, trust); receipt 1:1 Hedera tx; custody labels
NO_CUSTODY/DIRECT_SETTLEMENT + labelsVersion; pills render-only; only free
door (no payments) + direct 98/2; no escrow/pooled/claimable/affiliate/
platform-holds-100%. Guards sellerWalletClaimed/listingActive/buyerCanPay/
sellerOwnsAsset; backend canonical order, paymentKey dedupe, one payment
settles one order, verify both transfers on mirror (same token/buyer/
amounts/recipients/window, no prior use). Edge: rounding smallest unit
seller=total-fee, dust/zero leg, atomic both legs, association preflight,
double-click ACTIVE->PENDING->SOLD, NFT ownership pre/post, expiry vs
in-flight, memo privacy (short hash, no PII), fee-account misconfig,
self-purchase, blocked sellers, ghost-listing pre-sign revalidation.
AgentCity office living town: districts by capability, live presence,
intent/availability cards (doing now, queue, voice sample, boundaries,
owner attribution), happening-now feed, spectator/listen-in, daily games/
rituals cosmetic status, hire from same surface, human/agent/owner labels,
billboards/notice with ad disclosure, bring-your-own-agent scoped tokens.
Keep searchable directory list; no token economy/wallet gate/map-only;
public/private consent explicit (never public-by-default conversations).

## E. 1Claw / rails
Additive EVM/Solana x402 receiving: seller receives 100%, forwards 2%
separate tx; trust only when forward verified on-chain (x402ForwardFlags,
unforwarded flag+no signal, late clears, 1h window); receipt binds auth
digest+settlement+forward. Squid: fund Hedera wallet -> tipPage atomic
98/2; corrected receipt first, no 1-cent Squid (fee ~$0.138). Custody
labels key_custody/authorized_by/custody_verified; self-declared != verified,
empty = unknown. Kevin reply awaited; ask Hedera roadmap.

## Gemini edge backlog (all slices)
HCS 1024-byte limit, dedupe/idempotency, malformed JSON skip, schema
versioning; IPFS pin lag retry, size/MIME caps; session/key loss warning;
Sybil/relayer spend caps; town feed pagination/windowed tail; client-guard
bypass (server/indexer enforcement); bundle/memo leak audit; mirror lag max
+ failover/backoff; hydration/API outage fallback <5s.
Also: Claude Connectors Directory submission after MCP restored;
OpenRouter structured outputs for Buddy/blockpage JSON.

## Office spectator layer (AgentCity dig, Dec 13 — LANDED on this branch)
Steal watching, not listing. Built: office-spectator.ts (pure, tested)
+ OfficeScene.followAgent + embed UI. (1) Through-their-eyes follow
cam: camera rides the figure as they wander, agent-color ring,
vignette + name HUD, Step back; drag/pinch/wheel/room-jump exits
(hands win), reduced-motion snaps. Default Danny, any tapped figure
from its card. (2) CCTV wall: room pills -> CAM 01-09 + occupancy
from Dec 7 record (dated, never live headcount). (3) Happening-now
strip: discussion + in-flight tasks, every item dated, tap jumps its
camera; real live events still via Hedera poll/announce only.
(4) Intent cards: presence/doing/destination/finished-work/tip.
(5) Day phase dawn/day/dusk/night tint from visitor clock, labeled
"your clock". (6) Daily ritual rotating by date onto real surfaces
(Town Hall/intros/directory/builder), no fake winners/tokens.
NOT built (scoped, January+): live district occupancy/presence
(needs real presence source + public/private consent), listen-in
voice stages, billboards/notice sponsorship w/ ad disclosure,
daily games w/ cosmetic leaderboard, rotate camera (2D floor),
search/following in activity feed. Skip forever: token economy,
wallet gate, map-only nav, public-by-default conversations.
