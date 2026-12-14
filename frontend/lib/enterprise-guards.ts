/**
 * Dec 14 2026 enterprise Hedera scope + Lab checks, branch-only helpers.
 * Pure planning/validation only: no contract deploy, no spend, no server key,
 * no custody/escrow. Callers fetch mirror/HTS state and submit user-signed txs;
 * these functions decide whether a plan is safe and label degraded state.
 */

export interface GuardResult { ok: boolean; reasons: string[] }
const result = (reasons: string[]): GuardResult => ({ ok: reasons.length === 0, reasons });
const posInt = (v: string): bigint | null => {
  try { const n = BigInt(v); return n > 0n ? n : null; } catch { return null; }
};

// 1. HTS custom-fee check: native fractional fee must encode exactly 98/2.
export interface HtsCustomFee {
  feeType: "fractional" | "fixed" | "royalty";
  numerator: number; denominator: number;
  collector: string; minAmount: string | null; maxAmount: string | null;
  allCollectorsExempt: boolean;
}
export function checkHtsCustomFee(input: {
  grossAmount: string; fee: HtsCustomFee; platformAccount: string;
  associated: { buyer: boolean; seller: boolean; platform: boolean };
}): GuardResult & { expectedFee: string | null; sellerNet: string | null } {
  const reasons: string[] = [];
  const gross = posInt(input.grossAmount);
  if (!gross) reasons.push("gross must be a positive integer string");
  if (input.fee.feeType !== "fractional") reasons.push("98/2 needs a fractional custom fee, not fixed/royalty");
  // Exact 2%: numerator/denominator === 200/10000, cross-multiplied (no floats).
  if (input.fee.numerator * 10000 !== 200 * input.fee.denominator)
    reasons.push("custom fee is not exactly 2%");
  if (input.fee.collector !== input.platformAccount) reasons.push("fee collector is not the platform account");
  if (input.fee.allCollectorsExempt) reasons.push("collector-exempt flag would bypass the fee");
  for (const [who, ok] of Object.entries(input.associated))
    if (!ok) reasons.push(`${who} not associated with token (preflight)`);
  let expectedFee: string | null = null, sellerNet: string | null = null;
  if (gross) {
    const fee = (gross * 200n) / 10000n;
    expectedFee = fee.toString(); sellerNet = (gross - fee).toString();
    const min = input.fee.minAmount ? posInt(input.fee.minAmount) : null;
    const max = input.fee.maxAmount ? posInt(input.fee.maxAmount) : null;
    if (input.fee.minAmount && !min) reasons.push("min fee must be a positive integer string");
    if (input.fee.maxAmount && !max) reasons.push("max fee must be a positive integer string");
    if (min && fee < min) reasons.push("2% fee below token minimum; split would not be exact");
    if (max && fee > max) reasons.push("2% fee above token maximum; split would not be exact");
  }
  return { ...result(reasons), expectedFee, sellerNet };
}

// 2. Atomic batch plan: buyer -> seller 98 + platform 2 (+ optional access leg),
// all-or-nothing, never via a platform/custody intermediate.
export interface BatchLeg { to: string; amount: string; purpose: "seller" | "platform" | "access" }
export function planAtomicBatch(input: {
  listingId: string; tokenId: string; grossAmount: string;
  buyer: string; seller: string; platform: string; custodyAccount?: string | null;
}): GuardResult & { legs: BatchLeg[]; atomic: true; boundListingId: string } {
  const reasons: string[] = [];
  const gross = posInt(input.grossAmount);
  if (!gross) reasons.push("gross must be a positive integer string");
  if (!input.listingId) reasons.push("batch must bind to a listing id");
  if (input.buyer === input.seller) reasons.push("buyer and seller must differ (no self-purchase)");
  if (input.custodyAccount) reasons.push("no custody intermediate; legs pay seller/platform direct");
  const legs: BatchLeg[] = [];
  if (gross) {
    const fee = (gross * 200n) / 10000n;
    legs.push(
      { to: input.seller, amount: (gross - fee).toString(), purpose: "seller" },
      { to: input.platform, amount: fee.toString(), purpose: "platform" },
    );
    const sum = legs.reduce((a, l) => a + BigInt(l.amount), 0n);
    if (sum !== gross) reasons.push("legs do not sum to gross");
  }
  return { ...result(reasons), legs, atomic: true, boundListingId: input.listingId };
}

// 3. Scheduled-tx plan: user-signed, direct payees only, expiry + creator cancel.
export function planScheduledTx(input: {
  purpose: "wantnext_expiry" | "milestone_reminder" | "receipt_supersede" | "collab_payout";
  creator: string; payer: string; payees: string[]; platform: string;
  executeAt: number; expiresAt: number; now: number;
  creatorSigned: boolean; platformKeyRequired: boolean; cancellableByCreator: boolean;
}): GuardResult & { directPayeesOnly: boolean } {
  const reasons: string[] = [];
  if (!input.creatorSigned) reasons.push("schedule must be creator/user-signed");
  if (input.platformKeyRequired) reasons.push("platform/server key must never be required");
  if (input.payer !== input.creator) reasons.push("payer must be the schedule creator (no third-party spend)");
  if (input.executeAt <= input.now) reasons.push("executeAt must be in the future");
  if (input.expiresAt <= input.executeAt) reasons.push("expiry must be after executeAt");
  if (!input.cancellableByCreator) reasons.push("creator must be able to cancel before execution");
  if (input.payees.length === 0) reasons.push("at least one direct payee required");
  if (new Set(input.payees).size !== input.payees.length) reasons.push("duplicate payees");
  return { ...result(reasons), directPayeesOnly: !input.platformKeyRequired };
}

// 4. Mirror subscription plan: cursor + dedupe + lag label + polling fallback.
// Cost guard: fallback polling never under 15s, paused when tab hidden (caller).
export function planMirrorSubscription(input: {
  topicIds: string[]; accountIds: string[]; cursor: string | null;
  lagSeconds: number; lagSloSeconds?: number; fallbackPollSeconds: number;
}): GuardResult & { mode: "subscription" | "polling_fallback"; degraded: boolean; dedupeKey: string } {
  const reasons: string[] = [];
  if (input.topicIds.length + input.accountIds.length === 0) reasons.push("subscribe to at least one topic/account");
  if (input.fallbackPollSeconds < 15) reasons.push("fallback polling under 15s burns quota; minimum 15s");
  if (input.lagSeconds < 0) reasons.push("lag cannot be negative");
  const degraded = input.lagSeconds > (input.lagSloSeconds ?? 60);
  return {
    ...result(reasons),
    mode: degraded ? "polling_fallback" : "subscription",
    degraded,
    dedupeKey: "topicId+sequenceNumber|txId+nonce",
  };
}

// 5. Threshold treasury policy: M-of-N, distinct signers, caps, no server key.
// Relay only packages already-signed payloads; it holds no treasury key.
export function checkThresholdTreasury(input: {
  threshold: number; signers: string[]; serverKeySigner: boolean;
  maxPerTransfer: string; maxPerPeriod: string; amount: string;
  recipient: string; whitelist: string[]; nonce: number; highestUsedNonce: number;
  expiresAt: number; now: number;
}): GuardResult {
  const reasons: string[] = [];
  if (input.serverKeySigner) reasons.push("server key must not be a treasury signer");
  if (new Set(input.signers).size !== input.signers.length) reasons.push("signers must be distinct");
  if (input.threshold < 2) reasons.push("threshold must be at least 2 (no single-signer treasury)");
  if (input.threshold > input.signers.length) reasons.push("threshold exceeds signer count");
  const amount = posInt(input.amount), perTx = posInt(input.maxPerTransfer), perPeriod = posInt(input.maxPerPeriod);
  if (!amount || !perTx || !perPeriod) reasons.push("amounts/caps must be positive integer strings");
  else {
    if (amount > perTx) reasons.push("amount exceeds per-transfer cap");
    if (amount > perPeriod) reasons.push("amount exceeds per-period cap");
  }
  if (input.whitelist.length > 0 && !input.whitelist.includes(input.recipient))
    reasons.push("recipient not whitelisted");
  if (input.nonce <= input.highestUsedNonce) reasons.push("nonce replay: must exceed highest used");
  if (input.now > input.expiresAt) reasons.push("authorization expired");
  return result(reasons);
}

// 6. Marketplace Lab check: signed terms, ownership, anti-double-sell,
// delivery proof, dispute window; platform can never seize/move seller assets.
export function checkMarketplaceListing(input: {
  sellerWalletClaimed: boolean; ownershipVerified: boolean; termsSigned: boolean;
  reservation: "none" | "timed" | "unique_token"; platformCanMoveAssets: boolean;
  deliveryProofHash: string | null; disputeWindowSeconds: number;
}): GuardResult {
  const reasons: string[] = [];
  if (!input.sellerWalletClaimed) reasons.push("free page cannot sell until wallet claims it");
  if (!input.ownershipVerified) reasons.push("asset ownership not verified pre-listing");
  if (!input.termsSigned) reasons.push("price/terms must be locked in a signed struct");
  if (input.reservation === "none") reasons.push("double-sell guard required (timed reservation or unique token)");
  if (input.platformCanMoveAssets) reasons.push("platform must never move/seize seller assets (no custody)");
  if (!input.deliveryProofHash) reasons.push("delivery proof hash required (hash-anchored, evidence off-chain)");
  if (input.disputeWindowSeconds <= 0) reasons.push("dispute window must be defined");
  return result(reasons);
}

// 7. Help-desk hand-off: pointed (alias only) vs connected (case + acceptance).
export interface HandoffProof {
  caseId: string | null; assignedAgentId: string | null;
  acceptedAt: number | null; firstResponseAt: number | null; closedAt: number | null;
  humanAuthored: boolean; outcome: string | null;
}
export function classifyHandoff(p: HandoffProof): {
  kind: "pointed" | "connected"; countsClean: boolean; missing: string[];
} {
  const missing: string[] = [];
  if (!p.caseId) missing.push("caseId");
  if (!p.assignedAgentId) missing.push("assignedAgentId");
  if (!p.acceptedAt) missing.push("acceptance");
  if (!p.firstResponseAt) missing.push("firstResponse");
  if (!p.humanAuthored) missing.push("humanAuthoredAction");
  if (p.closedAt && !p.outcome) missing.push("closureOutcome");
  const connected = missing.length === 0;
  // Only trace-backed connected counts clean toward trust (Boardy rule).
  return { kind: connected ? "connected" : "pointed", countsClean: connected, missing };
}

// 8. Office spectator privacy: consent, public rooms only, indicator, opt-out,
// recording needs separate consent, audit log; never private DM/screen/audio.
export function checkSpectator(input: {
  consent: boolean; roomPublic: boolean; spectatorIndicator: boolean;
  optOutAvailable: boolean; recording: boolean; recordingConsent: boolean;
  exposesPrivateDmOrScreen: boolean; auditLog: boolean;
}): GuardResult {
  const reasons: string[] = [];
  if (!input.consent) reasons.push("spectated agents/humans must consent");
  if (!input.roomPublic) reasons.push("only designated public rooms are spectatable");
  if (!input.spectatorIndicator) reasons.push("persistent spectator indicator required");
  if (!input.optOutAvailable) reasons.push("non-spectatable opt-out room required");
  if (input.recording && !input.recordingConsent) reasons.push("recording needs separate explicit consent");
  if (input.exposesPrivateDmOrScreen) reasons.push("never expose private DMs/screen/audio");
  if (!input.auditLog) reasons.push("audit log of who spectated whom/when required");
  return result(reasons);
}

// 9. MCP ergonomics for small models: shallow schema, one pagination scheme,
// structured 4xx with corrective hint, never empty/HTML error bodies.
export interface McpToolSpec {
  name: string; fieldCount: number; maxDepth: number;
  pagination: "cursor" | "page" | "both" | "none"; defaultsDocumented: boolean;
}
export function checkMcpTool(spec: McpToolSpec): GuardResult {
  const reasons: string[] = [];
  if (!/^[a-z][a-z0-9_]{2,40}$/.test(spec.name)) reasons.push("tool name: short snake_case, one operation");
  if (spec.fieldCount > 8) reasons.push("too many fields for small models (max 8)");
  if (spec.maxDepth > 2) reasons.push("schema too deep (max depth 2)");
  if (spec.pagination === "both") reasons.push("one pagination scheme only");
  if (!spec.defaultsDocumented) reasons.push("defaults documented; omitted = default, not error");
  return result(reasons);
}
export function mcpError(code: string, message: string, hint: string, retryAfterSeconds?: number) {
  return {
    code, message, hint,
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };
}
