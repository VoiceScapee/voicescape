/**
 * Dec 14 2026 evening Lab scopes, built branch-only (January integration).
 * Pure helpers, off-chain first: no new contract, no DID/VC, no server key,
 * no custody. Callers verify signatures / on-chain txs and pass results in;
 * these functions enforce binding, replay, windows, and trust weighting.
 */

// 1. Generic BYO EVM forward: seller keeps own rail, forwards 2% after sale.
export interface ByoForwardReceipt {
  saleId: string; seller: string; buyerHash: string; // hashed, never raw buyer id
  grossAmount: string; feeAmount: string; currency: string;
  platformAddress: string; railId: string; chainId: number;
  timestamp: number; // unix seconds, sale time
  disputed?: boolean;
}
export interface ByoForwardProof {
  txHash: string; from: string; to: string; amount: string;
  chainId: number; timestamp: number; signatureVerified: boolean;
}
export type ByoForwardStatus = "verified" | "unforwarded" | "unverified" | "disputed" | "replay";
export interface ByoForwardResult {
  status: ByoForwardStatus; trustWeight: "full" | "none";
  flag: string | null; receiptHash: string;
}
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
export function byoReceiptHash(r: ByoForwardReceipt): string {
  // Deterministic binding key (not a crypto hash; caller may sha256 it).
  return [r.saleId, r.seller.toLowerCase(), r.railId, r.chainId, r.grossAmount, r.feeAmount].join("|");
}
export function verifyByoForward(
  r: ByoForwardReceipt, proof: ByoForwardProof | null,
  usedReceiptHashes: ReadonlySet<string>,
  opts: { platformAddress: string; now: number; maxWindowSeconds?: number; toleranceBps?: number },
): ByoForwardResult {
  const receiptHash = byoReceiptHash(r);
  const none = (status: ByoForwardStatus, flag: string): ByoForwardResult =>
    ({ status, trustWeight: "none", flag, receiptHash });
  if (r.disputed) return none("disputed", "disputed: zero trust weight");
  if (usedReceiptHashes.has(receiptHash)) return none("replay", "receipt already used");
  if (!proof) return none("unforwarded", "2% forward not proven");
  const maxWindow = opts.maxWindowSeconds ?? 7 * 24 * 3600;
  const toleranceBps = opts.toleranceBps ?? 10; // 0.1% of gross
  let gross: bigint, fee: bigint, paid: bigint;
  try { gross = BigInt(r.grossAmount); fee = BigInt(r.feeAmount); paid = BigInt(proof.amount); }
  catch { return none("unverified", "amounts must be integer strings"); }
  if (gross <= 0n || fee <= 0n || paid <= 0n) return none("unverified", "invalid amounts");
  const expected = (gross * 200n) / 10000n;
  const tolerance = (gross * BigInt(toleranceBps)) / 10000n + 1n;
  const diff = fee > expected ? fee - expected : expected - fee;
  const checks: [boolean, string][] = [
    [proof.signatureVerified, "signed receipt not verified"],
    [TX_HASH.test(proof.txHash), "bad forward tx hash"],
    [proof.from.toLowerCase() === r.seller.toLowerCase(), "forward not from seller"],
    [proof.to.toLowerCase() === opts.platformAddress.toLowerCase(), "forward not to platform"],
    [r.platformAddress.toLowerCase() === opts.platformAddress.toLowerCase(), "receipt platform mismatch"],
    [proof.chainId === r.chainId, "chain mismatch"],
    [diff <= tolerance, "fee is not 2% of gross within tolerance"],
    [paid >= fee - tolerance && paid <= fee + tolerance, "forward amount mismatch"],
    [proof.timestamp >= r.timestamp && proof.timestamp <= r.timestamp + maxWindow, "forward outside window"],
    [opts.now <= r.timestamp + maxWindow, "receipt expired"],
    [r.timestamp <= opts.now + 300 && proof.timestamp <= opts.now + 300, "timestamps in future"],
  ];
  const failed = checks.find(([ok]) => !ok);
  if (failed) return none("unverified", failed[1]);
  return { status: "verified", trustWeight: "full", flag: null, receiptHash };
}

// 2. AuthorizationV1: signed mandate, attest/query only, never a spending key.
export type AuthorizationScope = "attest" | "query";
export interface AuthorizationV1 {
  version: "AuthorizationV1"; seller: string; desk: string;
  scopes: AuthorizationScope[]; railId: string | null;
  nonce: string; issuedAt: number; expiresAt: number;
  constraintsHash: string | null; chainId: number; domain: "VOICESCAPE_DESK";
}
export function verifyAuthorization(
  a: AuthorizationV1, signatureVerified: boolean,
  state: { revokedNonces: ReadonlySet<string>; usedNonces: ReadonlySet<string>; revokedAll?: boolean },
  opts: { desk: string; chainId: number; now: number; requiredScope: AuthorizationScope },
): { ok: boolean; reason: string | null } {
  const bad = (reason: string) => ({ ok: false, reason });
  if (a.version !== "AuthorizationV1" || a.domain !== "VOICESCAPE_DESK") return bad("bad version/domain");
  if (!signatureVerified) return bad("signature not verified");
  if (a.desk !== opts.desk || a.chainId !== opts.chainId) return bad("desk/chain mismatch");
  if (a.scopes.length === 0 || a.scopes.some((s) => s !== "attest" && s !== "query"))
    return bad("scope must be attest/query only; no spend scope in v1");
  if (!a.scopes.includes(opts.requiredScope)) return bad("required scope not granted");
  if (a.issuedAt > opts.now || opts.now > a.expiresAt) return bad("mandate not yet valid or expired");
  if (state.revokedAll || state.revokedNonces.has(a.nonce)) return bad("mandate revoked");
  if (state.usedNonces.has(a.nonce)) return bad("nonce already used (replay)");
  return { ok: true, reason: null };
}

// 3. Actor model: human/agent/org, principal, delegation, provenance.
export type ActorType = "human" | "agent" | "org";
export interface Actor { id: string; type: ActorType; principalId: string | null; controllers: string[] }
export function validateActor(a: Actor): string | null {
  if (!a.id) return "actor id required";
  if (a.type === "agent" && !a.principalId) return "agent must reference a principal (human/org)";
  if (a.type !== "agent" && a.principalId) return "only agents carry a principal";
  if (a.controllers.length === 0) return "at least one controller required";
  return null;
}
export interface Delegation {
  id: string; identityId: string; agentId: string; scopes: string[];
  expiresAt: number; maxUses: number | null; uses: number; revoked: boolean;
}
export function canAct(d: Delegation, scope: string, now: number): { ok: boolean; reason: string | null } {
  if (d.revoked) return { ok: false, reason: "delegation revoked" };
  if (now > d.expiresAt) return { ok: false, reason: "delegation expired" };
  if (!d.scopes.includes(scope)) return { ok: false, reason: "scope not delegated" };
  if (d.maxUses !== null && d.uses >= d.maxUses) return { ok: false, reason: "max uses reached" };
  return { ok: true, reason: null };
}
export function provenanceEvent(kind: string, actorId: string, subjectId: string, ref: string, scope: string | null, at: number) {
  return { kind, actorId, subjectId, ref, scope, at };
}

// 4. API-only free flow: scoped keys, quotas, machine-readable denials.
// Free identity root stays passkey/intro-code; no backend signing.
export type AgentStatus = "ACTIVE" | "LIMITED" | "SUSPENDED" | "BANNED";
export interface ApiDenial {
  error: { code: string; http: number; reason: string; policy: string | null; retryAfter: number | null; retry: "never" | "later" };
}
export function apiDenial(code: string, http: number, reason: string, policy: string | null = null, retryAfter: number | null = null): ApiDenial {
  return { error: { code, http, reason, policy, retryAfter, retry: http === 403 ? "never" : "later" } };
}
export function checkApiAccess(input: {
  status: AgentStatus; scopes: string[]; requiredScope: string;
  usedInWindow: number; quota: number; windowResetAt: number; now: number;
}): ApiDenial | null {
  if (input.status === "BANNED" || input.status === "SUSPENDED")
    return apiDenial("AGENT_" + input.status, 403, `agent is ${input.status.toLowerCase()}`, "agent-status");
  if (!input.scopes.includes(input.requiredScope))
    return apiDenial("SCOPE_NOT_GRANTED", 403, `scope ${input.requiredScope} not granted`, "scoped-keys");
  const quota = input.status === "LIMITED" ? Math.floor(input.quota / 4) : input.quota;
  if (input.usedInWindow >= quota)
    return apiDenial("RATE_LIMITED", 429, "quota exceeded", "rate-limit", Math.max(0, input.windowResetAt - input.now));
  return null;
}
