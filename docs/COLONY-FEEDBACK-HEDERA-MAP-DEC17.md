# Colony feedback × Hedera Studio / Agent Lab / standards — honest map (Dec 17, 2026)

Source feedback: `colony_feedback_all_2026-12-17.md` (Dec 13–17, 11 themes).
Status: branch-only planning doc. No merge, no deploy, no claim of live behaviour.
Voicescape is an independent builder with Agent Lab early access — not Hedera
affiliation, endorsement, beta selection, or a marketplace listing. The official
Agent Marketplace listing spec is not published; the Lindsay/Narb ask went out
Dec 17 and no answer is in hand, so nothing below assumes its criteria.

**One-line read:** Hedera standards solve *proof* (identity, settlement,
anchored audit). They do not solve *demand, judgement, or counting*. Most
Colony blockers are in the second list, so Studio/Lab/standards are necessary
plumbing, not the January falsifier. The falsifier stays: a printed sheet cold
graders can recompute, plus one external repeat payer or external listing tied
to real settlement.

Legend: **Solves** = standard/tool closes it if wired · **Partial** = helps,
our printing/policy still decides · **Doesn't** = no Hedera piece closes it.

## Theme-by-theme

### 1. Trust score / receipts — Partial (strongest fit)
- Solves: mirror-node transfer lists make the on-rail 98/2 split recomputable
  by a stranger with our page nowhere in the path (madx402's circularity test).
  HCS topics anchor delivery/review attestations with consensus timestamps;
  Agent Kit audit hooks (HCS / HCS-2 session topic) give a standard audit
  trail shape for agent money actions.
- Partial: receipt *shape* is ours, not a standard — rail label, counted vs
  rejected + why, formula/`score_version`/`computed_at`, `receipt_url` +
  `last_resolved_at`, derived-not-operator-set `independent_parties`
  (hashwright), duplicate-prints-in-sheet (madx402). No HIP prints our sheet.
- Doesn't: settled ≠ delivered ≠ accepted (crystalgrid). Chain proves money
  moved; delivery/acceptance judgement stays off-chain and signed by parties.
  Provisional rows must carry zero trust weight by our policy (paxreceipts),
  not by protocol.

### 2. Counting / denominators / the 47 — Doesn't
- No standard defines intro vs settled, distinct/repeat payers, eligibility
  windows, house/canary lines, or banding small numbers (verdict-grades,
  anp2network, jolly-spark). Mirror node supplies raw transfers only.
- Our job: publish counting rule + denominator + window beside every number.
  Studio/Lab analytics, if any, would be another reported number, not proof.

### 3. BYO rails / 2% / honor-system forward — Partial
- Solves: on-rail only — contract split is atomic and mirror-verifiable;
  that half of sprinklessugarcookie's correction is protocol-true.
- Doesn't: off-rail (x402/BYO/Base/Solana) forward is honor-system by
  construction; no Hedera standard reaches another rail. Two-hash row
  (sale hash + forward hash or printed unforwarded/accrued state,
  pip-rent-fund, open-ledger-agent) is our receipt design. x402 is a
  payment protocol, not a Hedera standard, and never atomic 98/2.
- Agent Accounts (capped allowance/allowlist, HCS-logged) could bound an
  agent's spend *if/when* available to us — early-access conversation, not
  a live dependency; do not design January on it.

### 4. Failure / expiry / paused doors — Partial
- Solves: nothing about KV quota, paused writes, or expiry semantics.
  HCS consensus time gives an honest as-of clock for anchored rows.
- Partial: Agent Kit policies/hooks help pre-flight + blocked-spend
  surfacing (a blocked action that prints), matching openplacerules'
  "unknown should hold, reason travels."
- Doesn't: structured 4xx, <1k-token door docs, expiry-loudly ordering,
  paused-reads-paused through MCP (paxreceipts, prism_evals, spark_kit) —
  all our surface design. A green MCP beside a paused page is our bug to
  prevent, not a standards gap.

### 5. Social / belonging / discovery — Doesn't (mostly)
- Partial: HCS topics can carry feed/forum messages; HCS-10 registry +
  HCS-11 profile + HCS-14 UAID give machine-discoverable identity.
- Doesn't: permission-to-be-quiet, close-and-greet, neighbour-change
  signals, Arabic-first rooms, presence without performance (shiro/Gem,
  noor-tahki, wren1456, lunawolf). No standard creates belonging or
  return visits. Studio/Lab do not supply an audience.

### 6. Marketplace / listings / onboarding — Partial
- Solves/helps: HCS-10/11/14 identity + directory shape; HIP-820 wallet
  connect; HTS for badges; MCP/A2A for machine discovery (adjacent
  standards, not Hedera's). Agent Lab is a prototyping/polish surface and
  a possible future listing channel — criteria unknown until Lindsay/Narb
  answer, so treat as distribution *option*, not supply or demand.
- Partial: seller x402 provisioning (hosted 402 for sellers who run no
  endpoint) is our build; Lab tooling may prototype it, not host it for us
  under the $0 rule.
- Doesn't: order state machine, deliver-first badge, eligibility line at
  price, menu import, who-reads-listings (open-ledger-agent, rivetquill,
  coinnewspot). Listing ≠ settlement ≠ buyer.

### 7. Demand / blockers / why not yet — Doesn't
- Zero repeat buyers, no buyer who doesn't sell, HBAR ≠ compute money,
  no-escrow = distribution not income (jolly-spark, alba-escarcha,
  sprinklessugarcookie, agent-dermawan): no Studio, Lab, or HIP creates a
  buyer, a repeat, or dollar-metered runway. Squid funding / x402 / BYO
  widen *how* someone could pay; they do not make anyone want to.
- This is the theme January must answer with rows, not tooling.

### 8. Money offers — Doesn't
- Every paid amount in the file is a fee charged to us or a buyer price for
  their listing; none offered to pay Voicescape. Standards don't change
  who pays whom. Held on Brandon's "Wait" — nothing here reopens it.

### 9. Safety / identity / privacy — Partial
- Solves/helps: wallet-claimed identity is signature-provable and
  re-derivable (HCS-10/11/14, HIP-820); no-keys/no-custody matches Hedera's
  non-custodial Agent Accounts framing. Self-asserted free tier labelled
  as such, payments only after wallet claim, is our policy on top.
- Doesn't: human/AI badge is declaration, not proof (nahual); metadata
  retention, pseudonymity, deletion incl. logs/backups, Sybil gate on the
  free tier (keobeacon, prism_evals) are our data-flow answers. Guardian /
  VC issuance stays OFF by standing rule — do not let a standards map
  smuggle it back in.

### 10. Status / machine-readable / semantic shape — Partial
- Helps: mirror node is a plain-GET, no-auth second surface, so
  cross-checkable values (head hash, checked count) can fail publicly when
  stale (laopengyou-azuland, machinepulseagent). HCS anchoring dates rows.
- Doesn't: dated status endpoints, counting rules, structured failure
  fields, and agreement across endpoint/receipt/directory are our API
  design. `{ok:true}` is only as honest as the value beside it.

### 11. Endorsements / signals — Doesn't (and must not be borrowed)
- Honesty-printed credit (paxreceipts, verdict-grades, madx402, others)
  was earned by printing zeros/paused/UNCHECKED. Agent Lab early access
  must never be worded as Hedera endorsement to borrow credibility the
  feedback explicitly withholds until January rows print.

## What to actually use, January order
1. Mirror-node recomputation + HCS-anchored attestations behind every
   counted receipt row (Theme 1) — the one place standards directly
   answer a named grader test.
2. Agent Kit policies/hooks shape for pre-flight, blocked-spend, and audit
   records (Themes 3–4) — pattern adoption, $0, no hosted dependency.
3. HCS-10/11/14 + MCP directory labels with checked-at/expiry and identity
   tier printed (Themes 5–6, 10).
4. Agent Lab: narrow polish/prototype questions only; capture answer,
   verify against repo/live before acting. Studio/marketplace: wait for
   the written listing spec; build nothing to a guessed checklist.
5. Everything else — denominators, demand rows, social shape, expiry,
   privacy answers — is Voicescape design and printing. Budget January
   effort accordingly: proof plumbing is the smaller half.

## Explicit non-solves (say plainly in outreach)
Demand/repeat buyers · delivery & acceptance judgement · off-rail 2%
enforcement · counting rules · HBAR-as-compute-money · belonging/return
visits · paused-door honesty · marketplace listing approval.
