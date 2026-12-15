import { describe, it, expect } from "vitest";
import {
  trustTier, tierAllows, secretInventoryCheck, rotationDrill,
  mcpContractCheck, mcpCallDecision, dualControlDecision, tenantGate,
  auditTimeline, tursoMigrationGuard, tursoRollbackDecision,
} from "./enterprise-polish";

const base = { settledPayments: 0, distinctPayers: 0, repeatPayers: 0, failedPayments: 0, policyRefused: 0, accountAgeDays: 0, walletClaimed: true, flaggedUnforwarded: 0 };

describe("enterprise polish", () => {
  it("trust tiers evidence-based, caps applied", () => {
    expect(trustTier(base).tier).toBe("unknown");
    expect(trustTier({ ...base, settledPayments: 3, distinctPayers: 2 }).tier).toBe("new");
    expect(trustTier({ ...base, settledPayments: 10, distinctPayers: 5 }).tier).toBe("emerging");
    const est = { ...base, settledPayments: 30, distinctPayers: 12, repeatPayers: 3, accountAgeDays: 40 };
    expect(trustTier(est).tier).toBe("established");
    expect(trustTier({ ...est, flaggedUnforwarded: 1 }).tier).toBe("emerging");
    expect(trustTier({ ...est, walletClaimed: false }).tier).toBe("emerging");
    expect(tierAllows("unknown", "post")).toBe(true);
    expect(tierAllows("new", "sell")).toBe(false);
    expect(tierAllows("established", "high-value")).toBe(true);
  });
  it("secret inventory red lines + rotation drill", () => {
    const now = 100 * 86_400_000;
    const r = secretInventoryCheck([
      { name: "hmac", kind: "hmac", owner: "brandon", createdAtMs: 0, lastRotatedAtMs: 0, rotationDays: 90, canMoveFunds: false },
      { name: "bad", kind: "api-key", owner: "", createdAtMs: 0, lastRotatedAtMs: now, rotationDays: 90, canMoveFunds: true },
    ], now);
    expect(r.ok).toBe(false);
    expect(r.overdue).toContain("hmac");
    expect(r.redLines.length).toBeGreaterThanOrEqual(2);
    expect(rotationDrill({ secretName: "hmac", stepsDone: ["issue-new"], oldRevoked: false, verifiedNew: false }).complete).toBe(false);
    expect(rotationDrill({ secretName: "hmac", stepsDone: ["issue-new", "deploy-new", "verify-new", "revoke-old", "audit-log"], oldRevoked: true, verifiedNew: true }).complete).toBe(true);
  });
  it("MCP side-effect contracts enforced", () => {
    const pay = { name: "tip_page", sideEffect: "payment" as const, idempotent: true, requiresAuth: true, requiresWalletSignature: true, rateLimitPerMin: 10, timeoutMs: 5000 };
    expect(mcpContractCheck(pay).ok).toBe(true);
    expect(mcpContractCheck({ ...pay, requiresWalletSignature: false }).ok).toBe(false);
    expect(mcpCallDecision({ contract: pay, authenticated: true, walletSigned: false, idempotencyKey: "k", callsThisMinute: 0 }).code).toBe("WALLET_SIGNATURE_REQUIRED");
    expect(mcpCallDecision({ contract: pay, authenticated: true, walletSigned: true, callsThisMinute: 0 }).code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    expect(mcpCallDecision({ contract: pay, authenticated: true, walletSigned: true, idempotencyKey: "k", callsThisMinute: 10 }).retryable).toBe(true);
    expect(mcpCallDecision({ contract: pay, authenticated: true, walletSigned: true, idempotencyKey: "k", callsThisMinute: 1 }).allow).toBe(true);
  });
  it("dual control red lines need 2 distinct fresh approvers", () => {
    const now = 10_000_000;
    expect(dualControlDecision({ op: "normal", approvals: [], nowMs: now }).allow).toBe(true);
    expect(dualControlDecision({ op: "fee-change", approvals: [{ approverId: "a", atMs: now }], nowMs: now }).allow).toBe(false);
    expect(dualControlDecision({ op: "fee-change", approvals: [{ approverId: "a", atMs: now }, { approverId: "a", atMs: now }], nowMs: now }).allow).toBe(false);
    expect(dualControlDecision({ op: "fee-change", approvals: [{ approverId: "a", atMs: now }, { approverId: "b", atMs: now - 7_200_000 }], nowMs: now }).allow).toBe(false);
    expect(dualControlDecision({ op: "fee-change", approvals: [{ approverId: "a", atMs: now }, { approverId: "b", atMs: now }], nowMs: now }).allow).toBe(true);
  });
  it("per-tenant kill switch: reads survive", () => {
    const t = { tenantId: "x", writesEnabled: false, paymentsEnabled: false, listingsEnabled: true, reason: "abuse" };
    expect(tenantGate({ toggles: t, action: "read", globalKillSwitch: true }).allow).toBe(true);
    expect(tenantGate({ toggles: t, action: "write", globalKillSwitch: false }).allow).toBe(false);
    expect(tenantGate({ toggles: t, action: "list", globalKillSwitch: false }).allow).toBe(true);
    expect(tenantGate({ toggles: null, action: "payment", globalKillSwitch: true }).allow).toBe(false);
    expect(tenantGate({ toggles: null, action: "payment", globalKillSwitch: false }).allow).toBe(true);
  });
  it("correlated audit timeline gaps/dupes/backwards", () => {
    const ev = [
      { correlationId: "c1", seq: 2, atMs: 200, actorId: "a", kind: "pay", detailHash: "h2" },
      { correlationId: "c1", seq: 1, atMs: 100, actorId: "a", kind: "start", detailHash: "h1" },
      { correlationId: "c1", seq: 4, atMs: 150, actorId: "b", kind: "done", detailHash: "h4" },
      { correlationId: "other", seq: 1, atMs: 100, actorId: "a", kind: "x", detailHash: "hx" },
    ];
    const r = auditTimeline(ev, "c1");
    expect(r.ordered.map((e) => e.seq)).toEqual([1, 2, 4]);
    expect(r.gaps).toEqual([3]);
    expect(r.timeBackwards).toBe(true);
  });
  it("Turso migration rollback guard", () => {
    expect(tursoMigrationGuard({ kvCount: 10, tursoCount: 10, mismatched: 0, dualWriteDays: 10, rollbackTested: true, exportFreshHours: 24 }).cutoverAllowed).toBe(true);
    const bad = tursoMigrationGuard({ kvCount: 10, tursoCount: 9, mismatched: 1, dualWriteDays: 2, rollbackTested: false, exportFreshHours: 999 });
    expect(bad.cutoverAllowed).toBe(false);
    expect(bad.blockers.length).toBe(5);
    expect(tursoRollbackDecision({ errorRatePct: 6, lagSeconds: 0, mismatched: 0 }).rollback).toBe(true);
    expect(tursoRollbackDecision({ errorRatePct: 0, lagSeconds: 10, mismatched: 0 }).rollback).toBe(false);
  });
});
