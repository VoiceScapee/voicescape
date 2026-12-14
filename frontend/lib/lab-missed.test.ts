import { describe, expect, it } from "vitest";
import {
  snapshotPolicy, checkDecisionPolicy, checkKeyRotation, checkDelegationAttestation,
  appendAudit, verifyAuditChain, riskThrottle, checkGovernanceChange,
  checkPartitionAccess, partitionKey, checkAiDecision, degradationPlan,
} from "./lab-missed";

describe("policy snapshots", () => {
  const p = { id: "pol1", version: "v3", effectiveFrom: 100, effectiveUntil: 200, rules: { feeBps: 200 } };
  it("hash binds decision, expired policy rejected", () => {
    const s = snapshotPolicy(p);
    expect(s.ok).toBe(true);
    expect(checkDecisionPolicy({ snapshot: p, snapshotHash: s.hash, decidedAt: 150, boundHash: s.hash }).ok).toBe(true);
    expect(checkDecisionPolicy({ snapshot: p, snapshotHash: s.hash, decidedAt: 250, boundHash: s.hash }).ok).toBe(false);
    expect(checkDecisionPolicy({ snapshot: p, snapshotHash: s.hash, decidedAt: 150, boundHash: "x" }).ok).toBe(false);
  });
});

describe("key rotation + delegation", () => {
  it("overlap then old key dies; unsigned rotation rejected", () => {
    const r = { actorId: "a1", oldKeyId: "k1", newKeyId: "k2", signedByOld: true, signedByNew: true, effectiveAt: 100, oldKeyRevokedAt: 200 };
    expect(checkKeyRotation(r, 150)).toMatchObject({ ok: true, activeKeyId: "k2" });
    expect(checkKeyRotation({ ...r, signedByOld: false }, 150).ok).toBe(false);
    expect(checkKeyRotation({ ...r, oldKeyRevokedAt: 50 }, 150).ok).toBe(false);
  });
  it("delegation scope/expiry/revoke, spend never delegable", () => {
    const d = { delegatorId: "h1", delegateId: "ag1", scope: ["post", "attest"], issuedAt: 0, expiresAt: 1000, revokedAt: null, signatureVerified: true };
    expect(checkDelegationAttestation(d, "post", 10).ok).toBe(true);
    expect(checkDelegationAttestation(d, "pay", 10).ok).toBe(false);
    expect(checkDelegationAttestation({ ...d, scope: ["spend"] }, "spend", 10).ok).toBe(false);
    expect(checkDelegationAttestation({ ...d, revokedAt: 5 }, "post", 10).ok).toBe(false);
  });
});

describe("audit hash chain", () => {
  it("verifies, tamper breaks", () => {
    const a = appendAudit(null, { correlationId: "c1", actorId: "h1", action: "post", at: 1 });
    const b = appendAudit(a, { correlationId: "c1", actorId: "ag1", action: "attest", at: 2 });
    expect(verifyAuditChain([a, b]).ok).toBe(true);
    expect(verifyAuditChain([a, { ...b, action: "pay" }]).ok).toBe(false);
  });
});

describe("risk throttle", () => {
  it("graduated limits, block high risk, invalid fails closed", () => {
    expect(riskThrottle({ riskScore: 0.1, requestsInWindow: 1, windowLimit: 100 }).allowed).toBe(true);
    expect(riskThrottle({ riskScore: 0.7, requestsInWindow: 25, windowLimit: 100 })).toMatchObject({ tier: "throttle", allowed: false });
    expect(riskThrottle({ riskScore: 0.95, requestsInWindow: 0, windowLimit: 100 }).tier).toBe("block");
    expect(riskThrottle({ riskScore: 2, requestsInWindow: 0, windowLimit: 100 }).allowed).toBe(false);
  });
});

describe("governance + partitioning", () => {
  it("threshold, notice, rollback required", () => {
    const c = { id: "g1", title: "fee policy", proposedAt: 0, effectiveAt: 100, approvals: ["a", "b"], requiredApprovals: 2, rollbackPlan: "revert pol", policySnapshotId: "pol2" };
    expect(checkGovernanceChange(c).ok).toBe(true);
    expect(checkGovernanceChange({ ...c, approvals: ["a", "a"] }).ok).toBe(false);
    expect(checkGovernanceChange({ ...c, effectiveAt: 0 }).ok).toBe(false);
  });
  it("cross-partition and PII denied, key stable", () => {
    const base = { actorId: "h1", actorPartition: "p1", dataPartition: "p1", dataOwnerId: "h2", containsPii: false, purpose: "read feed" };
    expect(checkPartitionAccess(base).ok).toBe(true);
    expect(checkPartitionAccess({ ...base, dataPartition: "p2" }).ok).toBe(false);
    expect(checkPartitionAccess({ ...base, containsPii: true }).ok).toBe(false);
    expect(partitionKey("h1", "feed")).toBe(partitionKey("h1", "feed"));
  });
});

describe("AI decision trail + degradation", () => {
  it("consequential needs human, provenance labelled", () => {
    const d = { decisionId: "d1", actorId: "ag1", model: "m1", promptVersion: "p1", inputsHash: "h", outputSummary: "draft", confidence: 0.9, consequential: true, humanApprovedBy: null, at: 1 };
    expect(checkAiDecision(d).ok).toBe(false);
    expect(checkAiDecision({ ...d, humanApprovedBy: "h1" })).toMatchObject({ ok: true, provenance: "ai+human-approved" });
  });
  it("degraded reads stale-labelled writes closed, single-flight recovery", () => {
    expect(degradationPlan({ primaryUp: true, snapshotAgeSeconds: null, recoveryInFlight: false }).mode).toBe("normal");
    expect(degradationPlan({ primaryUp: false, snapshotAgeSeconds: 60, recoveryInFlight: false }))
      .toMatchObject({ mode: "degraded", writes: "fail-closed", startRecovery: true });
    expect(degradationPlan({ primaryUp: false, snapshotAgeSeconds: 60, recoveryInFlight: true }).startRecovery).toBe(false);
    expect(degradationPlan({ primaryUp: false, snapshotAgeSeconds: null, recoveryInFlight: false }).reads).toBe("unavailable");
  });
});
