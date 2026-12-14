/**
 * Dec 14 2026 Lab missed-list helpers, branch-only.
 * Pure validation/planning: no custody, no server key, no DID/VC, no spend.
 * Hash here is a deterministic integrity link for ordering/tamper-evidence in
 * tests; production anchoring recomputes sha256 server-side before HCS anchor.
 */
export interface GuardResult { ok: boolean; reasons: string[] }
const result = (reasons: string[]): GuardResult => ({ ok: reasons.length === 0, reasons });

export function integrityHash(input: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}
const canonical = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canonical).join(",")}]`
  : v && typeof v === "object"
    ? `{${Object.keys(v as object).sort().map((k) => `${k}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`
    : JSON.stringify(v) ?? "null";

// 1. Policy snapshots: every decision binds the exact policy version in force.
export interface PolicySnapshot {
  id: string; version: string; effectiveFrom: number; effectiveUntil: number | null;
  rules: Record<string, string | number | boolean>;
}
export function snapshotPolicy(p: PolicySnapshot): GuardResult & { hash: string } {
  const reasons: string[] = [];
  if (!p.id || !p.version) reasons.push("policy snapshot needs id and version");
  if (p.effectiveUntil !== null && p.effectiveUntil <= p.effectiveFrom) reasons.push("policy window must end after it starts");
  if (Object.keys(p.rules).length === 0) reasons.push("policy snapshot with no rules proves nothing");
  return { ...result(reasons), hash: integrityHash(canonical(p)) };
}
export function checkDecisionPolicy(input: {
  snapshot: PolicySnapshot; snapshotHash: string; decidedAt: number; boundHash: string;
}): GuardResult {
  const reasons: string[] = [];
  if (input.boundHash !== input.snapshotHash) reasons.push("decision not bound to this policy snapshot hash");
  if (input.decidedAt < input.snapshot.effectiveFrom) reasons.push("decision before policy effective");
  if (input.snapshot.effectiveUntil !== null && input.decidedAt >= input.snapshot.effectiveUntil)
    reasons.push("decision under expired policy snapshot; re-decide under current policy");
  return result(reasons);
}

// 2. Key rotation + delegation attestations: overlap, then old key dies.
export interface KeyRotation {
  actorId: string; oldKeyId: string; newKeyId: string;
  signedByOld: boolean; signedByNew: boolean;
  effectiveAt: number; oldKeyRevokedAt: number; maxOverlapSeconds?: number;
}
export function checkKeyRotation(r: KeyRotation, now: number): GuardResult & { activeKeyId: string | null } {
  const reasons: string[] = [];
  if (r.oldKeyId === r.newKeyId) reasons.push("rotation to same key is not a rotation");
  if (!r.signedByOld) reasons.push("rotation must be signed by old key (continuity)");
  if (!r.signedByNew) reasons.push("rotation must be signed by new key (possession)");
  if (r.oldKeyRevokedAt < r.effectiveAt) reasons.push("old key revoked before new key effective: lockout gap");
  const maxOverlap = r.maxOverlapSeconds ?? 7 * 24 * 3600;
  if (r.oldKeyRevokedAt - r.effectiveAt > maxOverlap) reasons.push("key overlap window too long");
  const activeKeyId = reasons.length ? null : now >= r.oldKeyRevokedAt ? r.newKeyId : now >= r.effectiveAt ? r.newKeyId : r.oldKeyId;
  return { ...result(reasons), activeKeyId };
}
export interface DelegationAttestation {
  delegatorId: string; delegateId: string; scope: string[];
  issuedAt: number; expiresAt: number; revokedAt: number | null; signatureVerified: boolean;
}
export function checkDelegationAttestation(d: DelegationAttestation, action: string, now: number): GuardResult {
  const reasons: string[] = [];
  if (!d.signatureVerified) reasons.push("delegation attestation signature not verified");
  if (d.delegatorId === d.delegateId) reasons.push("self-delegation attests nothing");
  if (!d.scope.includes(action)) reasons.push(`action ${action} outside delegated scope`);
  if (d.scope.some((s) => /spend|transfer|withdraw/i.test(s))) reasons.push("spending scope never delegable here");
  if (now < d.issuedAt || now >= d.expiresAt) reasons.push("delegation not in its validity window");
  if (d.revokedAt !== null && now >= d.revokedAt) reasons.push("delegation revoked");
  return result(reasons);
}

// 3. Correlation audit hash chain: append-only, tamper-evident, one correlation id.
export interface AuditEntry {
  seq: number; correlationId: string; actorId: string; action: string;
  at: number; prevHash: string; hash: string;
}
export function appendAudit(prev: AuditEntry | null, input: Omit<AuditEntry, "seq" | "prevHash" | "hash">): AuditEntry {
  const seq = prev ? prev.seq + 1 : 0;
  const prevHash = prev ? prev.hash : "GENESIS";
  const hash = integrityHash(canonical({ ...input, seq, prevHash }));
  return { ...input, seq, prevHash, hash };
}
export function verifyAuditChain(entries: AuditEntry[]): GuardResult {
  const reasons: string[] = [];
  let prev: AuditEntry | null = null;
  for (const e of entries) {
    if (!e.correlationId) reasons.push(`entry ${e.seq} missing correlation id`);
    const expected = appendAudit(prev, { correlationId: e.correlationId, actorId: e.actorId, action: e.action, at: e.at });
    if (e.seq !== expected.seq || e.prevHash !== expected.prevHash || e.hash !== expected.hash)
      reasons.push(`audit chain broken at seq ${e.seq}`);
    if (prev && e.at < prev.at) reasons.push(`audit time goes backwards at seq ${e.seq}`);
    prev = e;
  }
  return result(reasons);
}

// 4. Risk throttle: graduated, machine-readable, never a silent block.
export type RiskTier = "allow" | "throttle" | "block";
export function riskThrottle(input: {
  riskScore: number; // 0..1
  requestsInWindow: number; windowLimit: number; baseRetryAfterSeconds?: number;
}): { tier: RiskTier; allowed: boolean; retryAfterSeconds: number | null; reason: string } {
  const base = input.baseRetryAfterSeconds ?? 60;
  if (!(input.riskScore >= 0 && input.riskScore <= 1))
    return { tier: "block", allowed: false, retryAfterSeconds: base, reason: "invalid risk score; fail closed" };
  if (input.riskScore >= 0.9)
    return { tier: "block", allowed: false, retryAfterSeconds: base * 10, reason: "risk score at/above block threshold" };
  const effectiveLimit = input.riskScore >= 0.6 ? Math.max(1, Math.floor(input.windowLimit / 4))
    : input.riskScore >= 0.3 ? Math.max(1, Math.floor(input.windowLimit / 2)) : input.windowLimit;
  if (input.requestsInWindow >= effectiveLimit)
    return { tier: "throttle", allowed: false, retryAfterSeconds: base, reason: `risk-adjusted limit ${effectiveLimit} reached` };
  return { tier: input.riskScore >= 0.3 ? "throttle" : "allow", allowed: true, retryAfterSeconds: null, reason: "within risk-adjusted limit" };
}

// 5. Governance change log: threshold approval, future effect, rollback named.
export interface GovernanceChange {
  id: string; title: string; proposedAt: number; effectiveAt: number;
  approvals: string[]; requiredApprovals: number; rollbackPlan: string; policySnapshotId: string;
}
export function checkGovernanceChange(c: GovernanceChange): GuardResult {
  const reasons: string[] = [];
  const distinct = new Set(c.approvals);
  if (c.requiredApprovals < 2) reasons.push("governance change needs at least 2 approvals");
  if (distinct.size < c.requiredApprovals) reasons.push("distinct approvals below threshold");
  if (c.effectiveAt <= c.proposedAt) reasons.push("governance change must take effect after proposal (notice window)");
  if (!c.rollbackPlan) reasons.push("governance change needs a rollback plan");
  if (!c.policySnapshotId) reasons.push("governance change must name the policy snapshot it creates");
  return result(reasons);
}

// 6. Data partitioning: tenant/actor isolation, PII stays in its partition.
export interface PartitionAccess {
  actorId: string; actorPartition: string; dataPartition: string;
  dataOwnerId: string; containsPii: boolean; purpose: string;
}
export function checkPartitionAccess(a: PartitionAccess): GuardResult {
  const reasons: string[] = [];
  if (!a.purpose) reasons.push("partition access needs a stated purpose");
  const own = a.actorId === a.dataOwnerId;
  if (!own && a.actorPartition !== a.dataPartition) reasons.push("cross-partition access denied");
  if (a.containsPii && !own) reasons.push("PII readable only by its owner partition actor");
  return result(reasons);
}
export function partitionKey(actorId: string, kind: string): string {
  return `${kind}:${integrityHash(actorId).slice(0, 8)}`;
}

// 7. AI decision trail: model + inputs hash + confidence + human gate.
export interface AiDecision {
  decisionId: string; actorId: string; model: string; promptVersion: string;
  inputsHash: string; outputSummary: string; confidence: number;
  consequential: boolean; humanApprovedBy: string | null; at: number;
}
export function checkAiDecision(d: AiDecision): GuardResult & { provenance: string } {
  const reasons: string[] = [];
  if (!d.model || !d.promptVersion) reasons.push("AI decision must name model and prompt version");
  if (!d.inputsHash) reasons.push("AI decision must hash its inputs (no raw PII in trail)");
  if (!(d.confidence >= 0 && d.confidence <= 1)) reasons.push("confidence must be 0..1");
  if (d.consequential && !d.humanApprovedBy) reasons.push("consequential AI decision needs human approval");
  if (d.consequential && d.confidence < 0.8 && !d.humanApprovedBy) reasons.push("low-confidence consequential decision blocked");
  return { ...result(reasons), provenance: d.humanApprovedBy ? "ai+human-approved" : "ai-autonomous" };
}

// 8. Resilience degradation: reads stale-labelled, writes fail closed, single-flight recovery.
export type DegradationMode = "normal" | "degraded" | "fallback";
export function degradationPlan(input: {
  primaryUp: boolean; snapshotAgeSeconds: number | null; maxStaleSeconds?: number;
  recoveryInFlight: boolean;
}): { mode: DegradationMode; reads: "live" | "stale-labelled" | "snapshot-labelled" | "unavailable";
     writes: "open" | "fail-closed"; startRecovery: boolean; label: string } {
  const maxStale = input.maxStaleSeconds ?? 24 * 3600;
  if (input.primaryUp)
    return { mode: "normal", reads: "live", writes: "open", startRecovery: false, label: "live" };
  const startRecovery = !input.recoveryInFlight; // single-flight: one recovery at a time
  if (input.snapshotAgeSeconds === null || input.snapshotAgeSeconds > maxStale)
    return { mode: "fallback", reads: "unavailable", writes: "fail-closed", startRecovery, label: "temporarily unavailable" };
  return { mode: "degraded", reads: "stale-labelled", writes: "fail-closed", startRecovery,
    label: `degraded · snapshot ${input.snapshotAgeSeconds}s old · writes paused` };
}
