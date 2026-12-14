import { describe, it, expect } from "vitest";
import {
  pickNext, queueAdmission, tenantFairShare, tenantOverShare,
  opDecision, paymentTransition, paymentRetryDecision,
  nextMode, modeBehavior, applyDials, limiterOutageDecision, type Dials,
} from "./lab-polish";

describe("lab polish", () => {
  it("aging prevents starvation: old background beats fresh normal", () => {
    const items = [
      { id: "bg", priority: "background" as const, enqueuedAtMs: 0, tenantId: "a" },
      { id: "n", priority: "normal" as const, enqueuedAtMs: 60_000, tenantId: "b" },
    ];
    expect(pickNext(items, 60_000)?.id).toBe("bg");
    expect(pickNext([items[1]], 60_000)?.id).toBe("n");
    expect(pickNext([], 0)).toBeNull();
  });
  it("queue reserve holds critical slots", () => {
    expect(queueAdmission({ depth: 95, cap: 100, priority: "background" }).accept).toBe(false);
    expect(queueAdmission({ depth: 95, cap: 100, priority: "critical" }).accept).toBe(true);
    expect(queueAdmission({ depth: 100, cap: 100, priority: "critical" }).accept).toBe(false);
  });
  it("tenant fairness caps whale, redistributes", () => {
    const r = tenantFairShare({
      tenants: [{ tenantId: "whale", demand: 1000 }, { tenantId: "small", demand: 10 }],
      totalSlots: 100,
    });
    expect(r.whale).toBeLessThanOrEqual(40);
    expect(r.small).toBe(10);
    expect(tenantOverShare({ tenantUsed: 50, totalUsed: 100 })).toBe(true);
    expect(tenantOverShare({ tenantUsed: 10, totalUsed: 100 })).toBe(false);
  });
  it("timeout/cancel: payment deadline = unknown-verify", () => {
    const c = { deadlineMs: 1000, cancelled: false };
    expect(opDecision({ control: c, nowMs: 500, kind: "write" }).action).toBe("proceed");
    expect(opDecision({ control: c, nowMs: 1500, kind: "write" }).action).toBe("timeout");
    expect(opDecision({ control: c, nowMs: 1500, kind: "payment" }).action).toBe("unknown-verify");
    expect(opDecision({ control: { ...c, cancelled: true }, nowMs: 0, kind: "read" }).action).toBe("cancel");
  });
  it("payment semantics: unknown never auto-resends, policy never retries", () => {
    expect(paymentTransition("pending", "unknown").ok).toBe(true);
    expect(paymentTransition("settled", "failed").ok).toBe(false);
    expect(paymentRetryDecision({ state: "unknown", idempotencyKey: "k1234567", verifiedAbsent: false }).retry).toBe(false);
    expect(paymentRetryDecision({ state: "unknown", idempotencyKey: "k1234567", verifiedAbsent: true }).retry).toBe(true);
    expect(paymentRetryDecision({ state: "policy_refused", idempotencyKey: "k", verifiedAbsent: true }).retry).toBe(false);
    expect(paymentRetryDecision({ state: "settled", idempotencyKey: "k", verifiedAbsent: true }).retry).toBe(false);
  });
  it("mode hysteresis: no flap, recovery dwell", () => {
    expect(nextMode({ current: "normal", usagePct: 80, modeSinceMs: 0, nowMs: 1000 }).mode).toBe("degraded");
    // 70% is inside band: stays degraded, does not bounce to normal
    expect(nextMode({ current: "degraded", usagePct: 70, modeSinceMs: 0, nowMs: 999_000 }).mode).toBe("degraded");
    // recovery below 60 but dwell not met: held
    expect(nextMode({ current: "degraded", usagePct: 50, modeSinceMs: 0, nowMs: 1000 }).mode).toBe("degraded");
    expect(nextMode({ current: "degraded", usagePct: 50, modeSinceMs: 0, nowMs: 61_000 }).mode).toBe("normal");
    expect(nextMode({ current: "degraded", usagePct: 96, modeSinceMs: 0, nowMs: 1000 }).mode).toBe("fallback");
    expect(modeBehavior("fallback").writes).toContain("fail-closed");
  });
  it("reloadable dials: bounded, versioned, atomic last-known-good", () => {
    const cur: Dials = { version: 1, kvDailyBudget: 8000, mirrorRps: 20, queueCap: 500, shedUsagePct: 90, pollIntervalMs: 60000 };
    expect(applyDials(cur, { ...cur, version: 2, mirrorRps: 25 }).applied).toBe(true);
    const bad = applyDials(cur, { ...cur, version: 2, pollIntervalMs: 1000 });
    expect(bad.applied).toBe(false); expect(bad.dials).toBe(cur);
    expect(applyDials(cur, { ...cur, version: 1 }).applied).toBe(false);
  });
  it("limiter outage fail-conservative, never unlimited", () => {
    expect(limiterOutageDecision({ kind: "public-read", localCount: 999 }).allowed).toBe(true);
    expect(limiterOutageDecision({ kind: "payment-verify", localCount: 0 }).allowed).toBe(false);
    expect(limiterOutageDecision({ kind: "write", localCount: 4 }).allowed).toBe(true);
    expect(limiterOutageDecision({ kind: "write", localCount: 5 }).allowed).toBe(false);
    expect(limiterOutageDecision({ kind: "onboarding", localCount: 99 }).mode).toBe("fail-conservative");
  });
});
