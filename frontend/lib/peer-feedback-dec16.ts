/**
 * Dec 16 2026 peer/Boardy feedback, January branch-only pure helpers.
 * No keys/funds/custody. Callers verify chain/signature facts and pass them in.
 */

// 1. Connected counting: external demand only. Guard tests = proof line;
// house/self/platform-run agents = house line, never connected.
export type PayerRelation = "external" | "house" | "self" | "platform-run-agent" | "canary";
export interface ConnectedInput {
  settled: boolean;
  payerRelation: PayerRelation;
  purpose?: "purchase" | "guard-test" | "canary" | "fixture";
  priorExternalSettled?: boolean;
  externalListing?: boolean;
  listingRef?: string | null;
}
export function classifyConnected(i: ConnectedInput) {
  if (i.purpose === "guard-test" || i.purpose === "fixture")
    return { line: "proof" as const, countsConnected: false, reason: "guard/fixture proves mechanism, not demand" };
  if (i.payerRelation !== "external" || i.purpose === "canary")
    return { line: "house" as const, countsConnected: false, reason: "house/self/platform-run/canary never counts connected" };
  if (!i.settled)
    return { line: "pointed" as const, countsConnected: false, reason: "not settled" };
  if (i.priorExternalSettled)
    return { line: "connected" as const, countsConnected: true, reason: "external repeat payer came back to buy" };
  if (i.externalListing && i.listingRef)
    return { line: "connected" as const, countsConnected: true, reason: "external listing tied to real settlement" };
  return { line: "pointed" as const, countsConnected: false, reason: "external settled, neither repeat nor external-listing test yet" };
}
/** 1-cent Bacon Badge: only an external buyer counts; self/agent purchase is wash-flagged house. */
export function badgePurchaseCounts(i: { buyerRelation: PayerRelation; settled: boolean }) {
  const c = classifyConnected({ settled: i.settled, payerRelation: i.buyerRelation, externalListing: true, listingRef: "bacon-badge" });
  // Badge is platform listing, so external first buy is a real external settlement test,
  // but label it distinctly from external-seller listing in reports.
  return { ...c, badge: "bacon-badge" as const, priceUsdCents: 1 as const,
    washFlag: i.buyerRelation !== "external", countsConnected: i.settled && i.buyerRelation === "external",
    line: i.settled && i.buyerRelation === "external" ? "connected" as const : c.line };
}

// 2. Fresh vs reused approval receipt. Standing grants: attest/query only, never spend.
export type StandingScope = "attest" | "query";
export function freshApprovalReceipt(i: { purpose: string; domain: string; nonce: string; issuedAt: string; expiresAt: string; movesFunds: boolean; termsHash: string }) {
  if (!i.purpose || !i.domain || !i.nonce || !i.termsHash) throw new Error("fresh approval needs purpose/domain/nonce/termsHash");
  const span = Date.parse(i.expiresAt) - Date.parse(i.issuedAt);
  if (!Number.isFinite(span) || span <= 0 || span > 5 * 60_000) throw new Error("fresh approval window must be >0 and <=5m");
  return { approval: { kind: "fresh_signature" as const, purpose: i.purpose, domain: i.domain, nonce: i.nonce,
    issued_at: i.issuedAt, expires_at: i.expiresAt, moves_funds: i.movesFunds, terms_hash: i.termsHash, reused_from: null } };
}
export function reusedApprovalReceipt(i: { grantId: string; scope: string[]; grantIssuedAt: string; grantExpiresAt: string; uses: number; maxUses: number | null; revoked: boolean; termsHash: string; now: string }) {
  if (!i.grantId || !i.termsHash) throw new Error("reused approval needs grantId/termsHash");
  if (i.scope.length === 0 || i.scope.some(s => s !== "attest" && s !== "query"))
    throw new Error("standing grant scope attest/query only; spend never delegable");
  if (i.revoked) throw new Error("standing grant revoked");
  if (Date.parse(i.now) > Date.parse(i.grantExpiresAt)) throw new Error("standing grant expired");
  if (i.maxUses !== null && i.uses >= i.maxUses) throw new Error("standing grant max uses reached");
  return { approval: { kind: "standing_grant" as const, reused_from: i.grantId, scope: i.scope as StandingScope[],
    grant_issued_at: i.grantIssuedAt, grant_expires_at: i.grantExpiresAt, uses: i.uses, max_uses: i.maxUses,
    revoked: false, terms_hash: i.termsHash, moves_funds: false as const } };
}

// 3. Pending naming / retryable / retention. Unknown is never terminal-failure naming.
export type SettlementSignalState = "settled" | "policy_refused" | "seller_misconfigured" | "service_down" | "outcome_unknown";
export function settlementSignal(i: { state: SettlementSignalState; reason: string; reconcileKey?: string | null; nextCheckAt?: string | null; disputeUntil?: string | null; refundUntil?: string | null }) {
  const retentionUntil = [i.disputeUntil, i.refundUntil].filter(Boolean).sort().at(-1) ?? null;
  const base = { reason: i.reason, reconcile_key: i.reconcileKey ?? null, next_check_at: i.nextCheckAt ?? null, retention_until: retentionUntil };
  switch (i.state) {
    case "outcome_unknown":
      if (!i.reconcileKey) throw new Error("outcome_unknown needs reconcile key (original settlementId)");
      return { ...base, code: "settlement_pending" as const, outcome: "outcome_unknown" as const, retryable: false, retry: "reconcile-only" as const, seller_action_required: false, terminal: false };
    case "policy_refused": return { ...base, code: "policy_refused" as const, retryable: false, retry: "never" as const, seller_action_required: false, terminal: true };
    case "seller_misconfigured": return { ...base, code: "payment-method-required" as const, retryable: false, retry: "never" as const, seller_action_required: true, terminal: true };
    case "service_down": return { ...base, code: "service_down" as const, retryable: true, retry: "later" as const, seller_action_required: false, terminal: false };
    case "settled": return { ...base, code: "settled" as const, retryable: false, retry: "none" as const, seller_action_required: false, terminal: true };
  }
}

// 4. Degraded listing: deterministic entry immediate; exit on evidence, never timer/ack.
export function degradedListing(i: { deterministicRejection: boolean; lastChecked: string; lastSuccessfulSettlement: string | null;
  successfulSettlementAfterDegraded?: boolean; sellerReverified?: boolean; acknowledged?: boolean; now: string }) {
  const exitEvidence = Boolean(i.successfulSettlementAfterDegraded || i.sellerReverified);
  const degraded = i.deterministicRejection && !exitEvidence;
  return { status: degraded ? "degraded" as const : "active" as const, degraded,
    alertSellerNow: degraded, exitEvidence, timerExit: false as const, ackExit: false as const,
    last_checked: i.lastChecked, last_successful_settlement: i.lastSuccessfulSettlement,
    reason: degraded ? "deterministic settlement rejection; exit requires successful settlement or facilitator-checked re-verification"
      : exitEvidence ? "exit evidence present" : "no deterministic rejection" };
}

// 5. Approval-method tiers + observer agreement/staleness (payTo/identity rotation).
export const APPROVAL_METHODS = ["old_wallet_signature","history_wallets_signature","payment_history","linked_account","first_registration","operator","before_approvals"] as const;
export type ApprovalMethod = (typeof APPROVAL_METHODS)[number];
export function approvalMethodTier(m: ApprovalMethod) {
  const rank = APPROVAL_METHODS.indexOf(m);
  return { method: m, rank, strength: rank <= 1 ? "strong" as const : rank <= 3 ? "medium" as const : "weak" as const,
    warn: rank >= 3 ? "authorised by linked/operator access, not the paid wallet itself" : null };
}
export function observerAgreement(i: { agreeCount: number; observerCount: number; lastConfirmedAt: string; now: string; staleAfterHours?: number }) {
  if (i.observerCount <= 0 || i.agreeCount < 0 || i.agreeCount > i.observerCount) throw new Error("bad observer counts");
  const quorum = Math.ceil(i.observerCount * 0.75); // 3 of 4
  const ageMs = Date.parse(i.now) - Date.parse(i.lastConfirmedAt);
  const stale = !Number.isFinite(ageMs) || ageMs > (i.staleAfterHours ?? 3) * 3600_000;
  const agreed = i.agreeCount >= quorum;
  return { agree_count: i.agreeCount, observer_count: i.observerCount, quorum, agreed, stale,
    countsAsMatch: agreed && !stale, label: stale ? "stale" as const : agreed ? "match" as const : "not_declared" as const };
}

// 6. Revocation-status evidence row (AMEP vectors/must-reject mapping, Dec 16).
// A caller-asserted revoked:boolean cannot express stale/unavailable shapes;
// the status read itself is evidence: lookup state, status-as-of, invocation
// and effect times print separately. Unchecked never reads clean.
export type RevocationLookup = "answered_not_revoked" | "answered_revoked" | "lookup_unavailable" | "lookup_never_made";
export function revocationStatusRow(i: { grantId: string; invocationAt: string; effectAt: string;
  lookup: RevocationLookup; statusAsOf?: string | null; lookupAt?: string | null; revokedAt?: string | null; source?: string | null }) {
  const inv = Date.parse(i.invocationAt), eff = Date.parse(i.effectAt);
  if (!i.grantId || !Number.isFinite(inv) || !Number.isFinite(eff) || eff < inv)
    throw new Error("revocation row needs grantId and invocationAt <= effectAt");
  const base = { grant_id: i.grantId, invocation_at: i.invocationAt, effect_at: i.effectAt,
    lookup: i.lookup, status_as_of: i.statusAsOf ?? null, lookup_at: i.lookupAt ?? null,
    revoked_at: i.revokedAt ?? null, source: i.source ?? null };
  const unresolved = (code: string) => ({ ...base, outcome: "unresolved" as const, code, missing: "revocation_status" as const, clean: false as const });
  if (i.lookup === "lookup_never_made") return unresolved("revocation-status-lookup-never-made");
  if (i.lookup === "lookup_unavailable") return unresolved("revocation-status-lookup-made-and-unavailable");
  const asOf = i.statusAsOf ? Date.parse(i.statusAsOf) : NaN;
  if (!Number.isFinite(asOf)) return unresolved("revocation-status-missing-as-of");
  if (i.lookup === "answered_revoked") {
    const rev = i.revokedAt ? Date.parse(i.revokedAt) : asOf;
    if (rev <= eff) return { ...base, outcome: "violated" as const, code: "status-shows-revoked-before-action", missing: null, clean: false as const };
    return { ...base, outcome: "clean" as const, code: "revoked-after-effect", missing: null, clean: true as const };
  }
  if (asOf < inv) return unresolved("stale-revocation-status");
  if (asOf < eff) return unresolved("status-current-at-the-invocation-but-stale-at-the-effect");
  return { ...base, outcome: "clean" as const, code: "status-current-as-of-the-effect", missing: null, clean: true as const };
}

// 7. Coverage row (Mike Fluff MCP Financial #22): window is server evidence
// or unspecified; a client's own request interval never substitutes.
// unchecked (no read) != unavailable (read, no usable answer) != mismatch
// != confirmed; degraded two-source check prints confirmed-by-one-source.
export type CoverageState = "unchecked" | "unavailable" | "mismatch" | "confirmed";
export function coverageRow(i: { state: CoverageState; source?: string | null;
  serverWindow?: { from: string; to: string; exhausted: boolean } | null;
  clientInterval?: { from: string; to: string } | null;
  sourcesConfirmed?: number; sourcesRequired?: number; checkedAt?: string | null }) {
  const confirmed = i.sourcesConfirmed ?? (i.state === "confirmed" ? 1 : 0);
  const required = i.sourcesRequired ?? 1;
  const degraded = i.state === "confirmed" && confirmed < required;
  return { state: i.state, source: i.source ?? null, checked_at: i.checkedAt ?? null,
    coverage: i.serverWindow ? { ...i.serverWindow, asserted_by: "server" as const } : "unspecified" as const,
    client_interval_substituted: false as const,
    client_interval: i.clientInterval ?? null, // evidence about client, never window
    sources_confirmed: confirmed, sources_required: required,
    print: degraded ? "confirmed-by-one-source" as const : i.state,
    clean: i.state === "confirmed" && !degraded };
}

// 8. Commit fence (Mike #20): `none` needs complete coverage AND fenced
// commit (delayed write would be rejected). Either half alone = unknown.
export function noneOutcome(i: { coverageComplete: boolean; commitFenced: boolean }) {
  const both = i.coverageComplete && i.commitFenced;
  return { outcome: both ? "none" as const : "unknown" as const,
    coverage_complete: i.coverageComplete, commit_fenced: i.commitFenced,
    missing: both ? null : !i.coverageComplete && !i.commitFenced ? "coverage_and_fence" as const
      : !i.coverageComplete ? "coverage" as const : "commit_fence" as const,
    agesOnClock: false as const };
}

// 9. Indexer lag (EslaM-X x402 #4253): lagging lookup is its own evidence
// kind; absence resolves settlement_pending only, never refused/no_record.
// Authoritative negative needs matchesOriginal AND authoritativeForOperation.
export function indexerLagEvidence(i: { consensusPosition?: number | null; indexedPosition?: number | null;
  found: boolean; matchesOriginal?: boolean; authoritativeForOperation?: boolean }) {
  const lag = i.consensusPosition != null && i.indexedPosition != null
    ? i.consensusPosition - i.indexedPosition : null;
  const authoritativeNegative = !i.found && Boolean(i.matchesOriginal) && Boolean(i.authoritativeForOperation) && lag === 0;
  return { kind: "indexer_lag" as const, lag_positions: lag, lag_known: lag !== null,
    found: i.found, authoritative_negative: authoritativeNegative,
    resolves: i.found ? "settled" as const : authoritativeNegative ? "no_record" as const : "settlement_pending" as const,
    neverResolves: ["refused"] as const, verifiedNotSafe: true as const };
}

// 10. Denial denominator (Microsoft #10782): decision row always emitted;
// denied/timeout/policy are named rows, approval rate denominator = asked.
// Argument hash needs canonicalization version beside it.
export type DecisionOutcome = "approved" | "denied" | "timeout" | "policy_refused";
export function decisionDenominator(rows: { outcome: DecisionOutcome; grantId?: string | null;
  source: "fresh" | "standing_rule"; argsHash?: string | null; canonicalizationVersion?: string | null }[]) {
  const count = (o: DecisionOutcome) => rows.filter(r => r.outcome === o).length;
  const asked = rows.length, approved = count("approved");
  return { asked, approved, denied: count("denied"), timeout: count("timeout"),
    policy_refused: count("policy_refused"),
    approval_rate: asked ? approved / asked : null, // null = unknown, never 0/1 by absence
    rows: rows.map(r => ({ ...r, hash_binding_checkable: Boolean(r.argsHash && r.canonicalizationVersion) })) };
}

// 11. 402 discriminator (Lev x402 #4293 v4/v5): status alone never decides.
// Fresh challenge vs spent-proof replay bodies can be identical; discriminator
// is client's presented-proof record, not response. Absent serverCode =
// no_discriminator, never mismatch/refusal evidence.
export function classify402(i: { presentedProof: boolean; outcomeKnown?: boolean;
  serverCode?: string | null; retryable?: boolean | null; branchRecordedAtBranch?: boolean }) {
  if (i.serverCode && i.retryable === false)
    return { meaning: "terminal_refusal" as const, signAgain: false, discriminator: "server_code" as const, server_code: i.serverCode };
  if (!i.presentedProof)
    return { meaning: "unpaid_fresh_challenge" as const, signAgain: true, discriminator: "client_presentation_record" as const, server_code: i.serverCode ?? null };
  return { meaning: i.outcomeKnown ? "fresh_challenge_spent_proof_known_outcome" as const
      : "fresh_challenge_spent_proof_unknown_outcome" as const,
    signAgain: false, discriminator: "client_presentation_record_not_response_body" as const,
    server_code: i.serverCode ?? null,
    report: i.serverCode ? "mismatch" as const : "no_discriminator" as const,
    branch_record_required: true as const,
    gradeable: Boolean(i.branchRecordedAtBranch) };
}

// 12. Anonymity (Lev): measured known-failing rows about a third party stay
// anonymous or become disclosure first. Vectors ours; measured result theirs.
export function measuredResultGuard<T extends Record<string, unknown>>(row: T, i: { disclosedToSubject: boolean; subjectIsUs?: boolean }) {
  if (i.disclosedToSubject || i.subjectIsUs) return { ...row, anonymity: "disclosed_or_self" as const };
  const { seller: _s, domain: _d, endpoint: _e, name: _n, ...rest } = row as Record<string, unknown>;
  return { ...rest, anonymity: "anonymous_pending_disclosure" as const,
    rule: "stay anonymous or disclose first; no name/domain/endpoint without prior disclosure" as const };
}
