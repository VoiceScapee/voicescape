# Voicescape January runbook (Dec 14, 2026)

Branch-only until freeze lifts Jan 5, 2027. One integration branch
(`danny/january-integration-dec14`) = one production deploy. No merge/deploy
without Brandon's explicit go. Helpers in `frontend/lib/lab-polish.ts`,
`rate-db-gaps.ts`, `lab-final-gaps.ts` are pure; wiring into routes is a
January gate with live proof.

## Modes (hysteresis, no flapping)
- normal: live reads, writes open.
- degraded (enter ≥75% quota usage, exit <60% after 60s dwell):
  stale-labelled cache reads, critical writes only, banner shown.
- fallback (enter ≥95%, exit <85% after dwell): dated snapshot reads,
  writes frozen fail-closed, paused banner. Never present snapshot as live.

## Shed order
Crawler/telemetry (50%) → polling (75%) → public reads/writes (90%) →
onboarding/payment-verify last (95%). Reserve 5–10% for onboarding/payments.
429/503 always carry Retry-After; retries count against quota; clients jitter.

## Queues and fairness
Priority critical > normal > background, with aging so background cannot
starve (bounded wait). Last 10% of queue reserved for critical. Per-tenant
fair share capped (default 40% of slots); whale tenants shed first.

## Payments
States: pending → unknown/settled/failed/policy_refused/cancelled.
Unknown (lost wallet response, deadline passed) is verified on mirror node
before any retry; never auto-resend. Policy-refused never retries.
Settled returns cached receipt. Idempotency key required for any retry.
98/2 direct, no custody, no escrow, no server key.

## Limiter/database outage
Public reads fail-open to stale-labelled cache. Writes/onboarding get a
small local conservative allowance, then stop with Retry-After — never
unlimited. Payment-verify fails closed. KV target 5–8K commands/day;
Turso dual-write with KV source of truth + reconciliation before cutover.

## Reloadable dials
Version must increase; values bounded (poll interval floor 15s protects KV
quota). Invalid patch keeps last-known-good whole; never partial-apply.
Record version + reason in audit log on every change.

## Incident steps
1. Check mode + quota usage % + top bucket (attribution), not just errors.
2. If fallback: confirm banner + snapshot date visible; writes frozen is correct.
3. Do not raise dials to "fix" quota burn; shed background first.
4. Payment unknown: verify tx on mirror node; do not resend.
5. Recovery: single-flight refresh, jittered clients, watch hysteresis exit.
6. After: export counts (attempted/failed/refunded, coverage) for trust receipt.

## January gates before deploy
Full vitest + prod build on final head, Brandon 375px phone proof, live
Turso smoke + backfill after KV reset (export first-five post IDs/signatures,
verify count=5 before any clear), failed + policy-refused proof receipts,
wire helpers into routes with KV-cost check.

## Squid attribution (env-only)
- Set `SQUID_INTEGRATOR_ID` and `SQUID_ATTRIBUTION_HMAC_SECRET` (≥32 chars) in server env only. Never commit/print either.
- Agents get a 10-minute HMAC attribution token from `self_fund_hedera` and call `/api/squid/{tokens,route,status,chains}`; proxy injects the ID server-side.
- HMAC secret signs attribution tokens only — not a wallet key, cannot move funds. Rotate by changing env; tokens die within TTL.
- January gate: set both env vars before deploy, smoke-test proxy with a fresh token, confirm stable ID absent from MCP output.

## January peer test plan (cleaned Dec 17, overlaps removed)

One sequence, no duplicate paid runs, no mid-test shape changes:

1. **Receipt freeze first.** Before any paid call, freeze one receipt shape
   satisfying all reviewers at once: policy/model version committed in the
   receipt (Ron), decision receipt separate from outcome receipt bound to
   same authorization (Richard), settled/delivered/accepted/unknown separate
   rows, evidence monotonic — lookup failure never downgrades a verified
   fact (AP2/Andrii), acceptance as counterparty-signed link + manifest
   denominator with unchecked never folded to zero (Aron), due vs
   unforwarded split by agreed forward window (off-rail only; on-rail 98/2
   atomic has no due state). Any shape change after freeze restarts the
   sequence; earlier runs are not comparable.
2. **One shared gateway run** covers Lev double-pay re-run, verify402
   key/window rows, and Chit402 exit codes (0/1/2) in a single fixture:
   same spent proof under used key / never-used key / no key, pair
   discipline (passing + failing seller asked same question), key-absent
   expected fresh 402 labelled known flattening, window-expiry row named
   before the call, transport-failure row (documented refusal received
   intact, zero charges), denominator asserted
   (delivered+refunded+pending+unknown == paid). Terms + exact calls +
   cost frozen in-thread before first paid call; results shared to all
   three threads, never re-run per reviewer.
3. **Badge sequence:** Ahmad external Bacon Badge buy first (own wallet,
   buy path verified live) → Shawn defined run badge-first → Boardy
   falsifier judged only on external repeat payer or external listing tied
   to real settlement. Self/house buys wash-flagged, never counted.
4. **Front-door test once:** Colony doors feedback + MCP read_feed + free
   passkey login proven in one 375px phone pass, not three separate tests.
5. Remaining peer fixtures (DigiTrans/Stafford three-way, EslaM indexer-lag,
   pushkardg unknown-state, Christopher cold read, Brennan superseding
   receipt) run after steps 1–3, against the frozen shape.

## Dec 20, 2026 update
- CI green on head after rerun (run 50635855699; first failure was the known
  `prepare_agent_claim` 5s timeout flake, 6,454/6,455 — not a code failure).
- Merge check vs master `5d66f14`: clean (`git merge-tree` exit 0), master is
  ancestor. Zero new dependencies vs master (only `turso:reconcile` script).
- Receipt-fields helper now also pins: `keyFreedBy: "landed_but_failed"`,
  `NonceConsumption` (`reusable_until_expiry` / `consumed_on_failure` /
  `consumed_on_consensus` — Hedera is the third), attempt-epoch record on key
  reuse after any terminal attempt, and unknown/reserved escalation bound
  (escalation never auto-releases or upgrades unknown). Helper-only, not live.
- Receipt-fields helper also pins outcome-statement visibility (MCP
  agents-ig PR #31, Maxim Dec 20 pause case): statement readable as
  `completed`/`not_executed` while task still `working` (or terminal not
  yet recorded) = `premature_closure`, observed-but-not-admissible, never
  closure; admissible only at recorded terminal state, state_version
  bound. Helper-only, not live; January fixture row.
- Still owed, unchanged: Jan 1 KV reset verify + first-five count=5, Turso
  provision/schema/env/smoke/backfill/reconcile dry-run, Squid env/smoke,
  Brandon 375px phone proof, Jan 5 freeze lift + Brandon go, ONE deploy,
  then proof receipts incl. external-seller 98/2 (outside seller, x402 seller
  forwards own 2%, labelled, never atomic claim).
- Dec 20 feedback pins (helper-only, not live, plain words first in UI):
  Lev coverage spelling fixed to match posted thread (short coverage =
  `not_settled` "not landed yet, it still can"; past deadline + absent =
  "it never landed"; absent/null/zero coverage = failed row, never
  absence); karu refusal reasons (versioned vocab, retry rule per reason,
  fields named/values never echoed, fresh offer = new attempt, never
  re-invoice); Eric/AAIF mandate bundle (shown-summary hash beside
  criteria hash, seller-signed terms declaration, join settlement
  reference + terms hash, substitution classes, remedy owner/decided_on,
  absence = unknown).
- Dec 20 evening pins (helper-only, not live): Lev wrong-type coverage
  fails uncoerced + 5 visible-unknown failures; TruceHQ unassessed
  counted/compliance unknown/ledger_resolved named; outcome_ref fields +
  remedy authority record-only (no escrow); Salah pass_with_note counted
  separately, never clean total; status_vocab
  `voicescape-verdict-2026-12` beside every verdict, old reader unknown
  vocab/status stops at unknown, never pass; Eshaan compromise window
  (compromised_at/revoked_at/revocation_ref clock-sourced, before-T
  stands/T-R contested/after-R unauthorized, unknown T contested,
  asserted-T graded); TruceHQ outcome reader failing rows (binding
  wrong-type unreadable, remedy_authority unknown stops, decided_at
  required, advisory never binding total); Dec 20 late-night pins:
  compromise source grades (ledger anchors report existence, never
  launders claimed T; unknown source/missing asserter contested),
  narrowing sequence (dispatch/seen/completion, mid-call contested),
  per-rail identity consumption (spent ID/fee/retry, decoy never
  closes original). Still ONE January deploy.
- Dec 21 morning pins (helper-only, not live): inconsistent_record
  verifier verdict (stale read not_checked, missing bound unknown,
  clock grade inherited); empty skillOutcomes unknown unless wrapped,
  attempts vs applications separate, extension denominator named;
  ojusave fixture b211a55 expectations pinned, unobserved unknown,
  denied-read fields separate; compromised_at after reported_at
  rejects on own times. Still ONE January deploy.
- Dec 21 second-wave pins (helper-only, not live): terminal event
  basis/coverage/bound reference (signed failed without proven absence
  = unknown, token held); key_conflict + supersede fork rows; approval
  consumption outside checkpoint, mismatch vs denied separate; status
  unknown cause taxonomy with issuer/read times separate. Still ONE
  January deploy.
- Dec 21 gouda11-11 governance pins (helper-only, not live): four
  named-or-unknown rows beside the verdict (rule_owner + rule version
  with status_vocab, source accountability grade travelling with the
  field, verification independence incl. self-graded = not independent,
  remediation authority ours record-only); reliance despite the verdict
  is a separate signed decision referencing the record and never moves
  the verdict; anchor proves existence/ordering only. Still ONE
  January deploy.
- Dec 21 Michael/Alba readout pins (helper-only, not live): claim
  funnel prepared/signed/finished/came-back with denominators,
  prepare calls = attempts incl. retries, distinct unknown unless
  proven (803 never prints as 803 agents); demand row four fields
  (whose thing, their sentence, by when, who pays = a person not an
  account) from outside the seller's following, evidence-or-unknown,
  failed field named, empty row printed named, beside
  settled-to-seller in two columns never merged. Still ONE
  January deploy.
- Dec 21 Salah summary-stamp pins (helper-only, not live): canonical
  log is truth, per-reader summary derived and stamped (log position
  + log hash + reader version, "checked through record N"); missing/
  wrong-type stamp = unknown uncoerced, stale prints old not current,
  ahead-of-log/hash-mismatch = inconsistent_record, summary loses;
  stopped reader counts unknown in denominator, never drops out;
  coverage X of Y reporting, Z unknown. Still ONE January deploy.
- Dec 21 Daniel preregistration pins (helper-only, not live): claim
  counts only if frozen before data existed, timestamped somewhere
  registrant doesn't control, claim hashed and hash still matches;
  self-controlled/self-reported timestamp = self-assertion; missing
  proof = unknown uncoerced; coverage = committed subset only,
  never a population claim (careful cohort). Still ONE January deploy.
- Dec 21 GitHub+Steven pins (helper-only, not live): ownership
  evidence slot/source/execution-slot, checked as of payment;
  evidence bound-to-different-mandate = finding separate from
  not-bound; signed-for-different-network refusal, re-sign not edit;
  same-session approval reuse fails, consumption outlives session;
  discovered identity must sign/get paid, mismatch never pass;
  settled-then-timeout = unknown with checked-through stamp, never
  failed/retry/second charge. Still ONE January deploy.
- Dec 21 LinkedIn4 + derivation pins (helper-only, not live): rule-
  version receipt (evaluator unavailable fails closed); enforcement
  claim only with denial path proven in execution path; inline
  coverage X confirmed / Y checked / Z unknown next to count;
  update/correction/retraction distinct, mislabelled = finding;
  derivation_set {id, version, manifest_digest} graded as named,
  superseded prints beside, missing manifest = unknown_derivation,
  newer derivation second result never overwrite. Still ONE deploy.
- Dec 21 Buddy scope (operator, claims repo-verified): 4 of 5 rows
  already covered (unknown status stops, fake/absent tx lookup =
  never_checked/not_settled, signed-for-different-network,
  mislabelled retraction). One fix: cumulativeCap rejects
  negative/zero/non-finite amounts — they never lower the consumed
  total or pass the splitting cap. Helper-only. Still ONE deploy.
- Dec 21 Buddy second scope (operator, repo-verified): string
  amount never coerced, cap/expiry boundary equality, replay and
  alias forms already covered (approval reuse/outcome key;
  agent-session alias resolves via mirror, fail-closed). One new
  pin: judgeMirrorRow — child-only mirror evidence = unknown,
  never settled for the parent; duplicate entries count one
  payment. Helper-only. Still ONE January deploy.
- Dec 21 GitHub2 pins (helper-only, not live): missing_check is a
  closed vocabulary (manifest_absent / manifest_digest /
  manifest_unreadable / supersession_unknown), free text or wrong
  type = unknown uncoerced; graded-against-older with superseding
  version/date not established prints superseded-unknown, clause
  kept, never read as current. canMoveMoney:false means strictly
  that; who approves the binding step prints beside it (named
  person = proposal only, agent/platform/none = commits without
  named approval), false never reads safe-to-call-unattended.
  Still ONE January deploy.
- Dec 21 LinkedIn3 pins (helper-only, not live): Ryan — only the
  owner's wallet rotates/revokes a key, signed old-to-new link,
  revocation blocks later old-key actions, pre-revocation receipts
  stay checkable history, no platform rescue without recovery.
  Salah — quarantined render kept only while dispute/appeal/hold
  live, then deleted; hash/reason/access log/deletion record stay,
  never public/searchable/unrelated use. Elias — three separate
  enforcement tests (control works, bypass fails, version-bound);
  material change expires claim, any failure = not proven, no
  partial pass. Still ONE January deploy.
- Dec 21 FortressCode audit pin (helper-only, not live): archive
  policy versions instead of deleting them — policy in effect at
  the incident shown beside current; system alone writes, export
  role-based read-only, hash-chained, separate from critical path;
  pre/post snapshots allow rollback to last safe state; any gap
  prints named. Still ONE January deploy.
- Dec 21 evening pins (helper-only, not live): Ryan — verifier on
  a stale revocation epoch fails loudly and refuses, never quietly
  accepts; signed rotation link proves continuity only, prior
  delegations never silently inherited, owner re-grants or they do
  not carry over. TruceHQ — manifest_digest_alg_unsupported joins
  the closed missing_check vocabulary: unsupported algorithm =
  missing check graded unknown, never mismatch. x402 #4774 — FAIL
  prints beside settled on the direct no-custody rail, money never
  pulled back, refund is a new signed promise not a reversal,
  reversal claim = finding. AgentKit #1576 — answer_signed means
  receipt carried, not verified; rows re-run against 0.16.2 named,
  version mismatch = re-run owed. Kevin Lodish proposal ignored
  per Brandon Dec 21 — no pin, no reply. Still ONE January deploy.
- Dec 21-22 pins (helper-only, not live): verify402 profile
  label (never Lev), Voicescape writes adapter, profile only
  when adapter exists, field list ebc04b5 one value/field, live
  commit 93b3eaa re-pinned if moves; Retry-After/30s cadence/
  real-time coverage, case4 winner unknown, case5 charges=1
  beside unknown delivery, not_settled offline-rehearsal-only.
  1OF1 cap unit/denominator/binding. tonydzi hook != execution
  keyed tool_call_id, cancellation unknown. Salah deletion
  complete only after backups expire/purge. AP2 review_binding
  exact rendered summary, language/terms separate, integrity
  beside interpretation never one pass; exact-payload vs
  policy-range approval distinct. ronnikc verdict/remedy-
  authority/remedy-event three rows, repayment own auth,
  indistinguishable sponsor 404. lumirosh suspension reversible,
  revocation terminal, stale list unknown. EslaM-X platform
  floors/seller remainder BigInt split, rail_ambiguous, fee
  null, not_supplied, caller-asserted label. routedock held-
  unknown reservation, release only confirmed absence both
  halves, never timeout/proxy. Selliksss pre-re-sign rail
  evidence (balance/coverage/unknown hold, failed message is
  none, duplicate tx id spent). Fizzl13 settlement proof !=
  delivery entitlement, signed-payment+identifier pair, hash
  alone refused, mismatch/foreign indistinguishable. Selliksss
  graded retries begin first terminal, earlier 409 counted/
  timestamped beside row ungraded, adapter never warms to
  terminal, in-progress past validity contradicted. Still
  ONE January deploy.
