import { describe, expect, it } from "vitest";
import {
  checkIdempotency, checkPartitions, etagMatches, jitteredDelayMs,
  mirrorRequestPlan, partitionKeys, pollIntervalMs, quotaAttribution,
  rateLimitHeaders, rateLimitedBody, shouldShed, tokenBucketConsume,
} from "./rate-db-gaps";

describe("rate-db gaps Dec14", () => {
  it("headers: Retry-After only when limited, draft RateLimit shape", () => {
    const denied = rateLimitHeaders({ allowed: false, used: 11, limit: 10, retryAfterMs: 1500 }, 60_000);
    expect(denied["Retry-After"]).toBe("2");
    expect(denied["RateLimit"]).toContain("remaining=0");
    expect(denied["RateLimit-Policy"]).toBe("10;w=60");
    const ok = rateLimitHeaders({ allowed: true, used: 1, limit: 10, retryAfterMs: 5000 }, 60_000);
    expect(ok["Retry-After"]).toBeUndefined();
    expect(rateLimitedBody({ allowed: false, used: 11, limit: 10, retryAfterMs: 1500 }, "slow down").code)
      .toBe("RATE_LIMITED");
  });
  it("partitions: viral global sheds non-onboarding, onboarding reserved to 95%", () => {
    const keys = partitionKeys({ ip: "1.2.3.4", actorType: "agent", actorId: "a1", route: "post" });
    expect(keys.actor).toContain("agent:a1");
    const base = { counts: { ip: 1, actor: 1, global: 920, onboarding: 1 },
      limits: { ip: 10, actor: 10, global: 1000, onboarding: 100 } };
    expect(checkPartitions({ ...base, isOnboarding: false }).ok).toBe(true);
    const over = { ...base, counts: { ...base.counts, global: 1001 } };
    expect(checkPartitions({ ...over, isOnboarding: false }).blockedBy).toBe("global");
    expect(checkPartitions({ ...over, isOnboarding: true }).blockedBy).toBe("global"); // >=95%
    const reserved = { ...base, counts: { ...base.counts, global: 940 } };
    expect(checkPartitions({ ...reserved, isOnboarding: true }).ok).toBe(true);
  });
  it("token bucket: refill, no boundary burst, retryAfter", () => {
    let s = { tokens: 2, updatedAtMs: 0 };
    s = tokenBucketConsume({ state: s, capacity: 2, refillPerSec: 1, nowMs: 0 }).state;
    s = tokenBucketConsume({ state: s, capacity: 2, refillPerSec: 1, nowMs: 0 }).state;
    const denied = tokenBucketConsume({ state: s, capacity: 2, refillPerSec: 1, nowMs: 0 });
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBe(1000);
    expect(tokenBucketConsume({ state: s, capacity: 2, refillPerSec: 1, nowMs: 1000 }).allowed).toBe(true);
  });
  it("quota attribution + shed ladder order", () => {
    const q = quotaAttribution({ buckets: { feed: 6000, mcp: 2000 }, dailyBudget: 10_000 });
    expect(q).toMatchObject({ total: 8000, usagePct: 80, topBucket: "feed", alert: 75 });
    expect(shouldShed("crawler", 50)).toBe(true);
    expect(shouldShed("polling", 74)).toBe(false);
    expect(shouldShed("onboarding", 94)).toBe(false);
    expect(shouldShed("payment-verify", 95)).toBe(true);
  });
  it("mirror budget under 50rps, page cap, lag degraded", () => {
    expect(mirrorRequestPlan({ rpsUsed: 21 }).ok).toBe(false);
    expect(mirrorRequestPlan({ rpsUsed: 5, limit: 101 }).ok).toBe(false);
    expect(mirrorRequestPlan({ rpsUsed: 5, limit: 100, lagMs: 60_000 }).degraded).toBe(true);
  });
  it("jitter, poll cadence, idempotency, etag", () => {
    expect(jitteredDelayMs({ attempt: 0, rand: () => 0 })).toBe(500);
    expect(jitteredDelayMs({ attempt: 0, retryAfterMs: 5000, rand: () => 0 })).toBe(5000);
    expect(pollIntervalMs(() => 0)).toBe(60_000);
    expect(pollIntervalMs(() => 0.999)).toBeLessThanOrEqual(120_000);
    const seen = { key: "key-1234", payloadHash: "h1", resultId: "r1" };
    expect(checkIdempotency({ key: "key-1234", payloadHash: "h1", seen }).replay).toBe(true);
    expect(checkIdempotency({ key: "key-1234", payloadHash: "h2", seen }).ok).toBe(false);
    expect(checkIdempotency({ key: "x", payloadHash: "h1", seen: null }).ok).toBe(false);
    expect(etagMatches('W/"abc"', '"abc"')).toBe(true);
    expect(etagMatches(null, '"abc"')).toBe(false);
  });
});
