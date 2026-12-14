/**
 * Dec 14 2026 rate-limit/database stay-up gaps, branch-only.
 * Standards: Meta partitions+usage% shed, IETF 429/Retry-After (RateLimit
 * headers are still draft Nov 2026 — shape adopted, not claimed as RFC),
 * Hedera public mirror 50 RPS/IP not production-guaranteed.
 * Pure helpers; no paid tier, no CAPTCHA/KYC on free door, no server key.
 */
export interface GuardResult { ok: boolean; reasons: string[] }
const result = (reasons: string[]): GuardResult => ({ ok: reasons.length === 0, reasons });

// 1. Headers: agents shape traffic from headers, not body parsing.
export interface RateResult { allowed: boolean; used: number; limit: number; retryAfterMs: number }
export function rateLimitHeaders(r: RateResult, windowMs: number): Record<string, string> {
  const resetSec = Math.max(0, Math.ceil(r.retryAfterMs / 1000));
  const headers: Record<string, string> = {
    "RateLimit": `limit=${r.limit}, remaining=${Math.max(0, r.limit - r.used)}, reset=${resetSec}`,
    "RateLimit-Policy": `${r.limit};w=${Math.max(1, Math.round(windowMs / 1000))}`,
  };
  if (!r.allowed) headers["Retry-After"] = String(Math.max(1, resetSec));
  return headers;
}
export function rateLimitedBody(r: RateResult, message: string): Record<string, unknown> {
  return {
    error: message, code: "RATE_LIMITED", limit: r.limit,
    retryAfterMs: r.retryAfterMs,
    hint: `retry after ${Math.max(1, Math.ceil(r.retryAfterMs / 1000))}s with jitter; retries count against quota`,
  };
}

// 2. Partitions: IP + actor + global; onboarding reserved headroom.
export type ActorType = "human" | "agent" | "org" | "unknown";
export interface PartitionKeys { ip: string; actor: string; global: string; onboarding: string }
export function partitionKeys(input: {
  ip: string; actorType: ActorType; actorId?: string; route: string;
}): PartitionKeys {
  const actor = input.actorId?.trim().slice(0, 128) || "anonymous";
  return {
    ip: `vs:rl:ip:${input.route}:${input.ip || "unknown"}`,
    actor: `vs:rl:actor:${input.route}:${input.actorType}:${actor}`,
    global: `vs:rl:global:${input.route}`,
    onboarding: `vs:rl:onboarding:${input.route}`,
  };
}
export function checkPartitions(input: {
  counts: { ip: number; actor: number; global: number; onboarding: number };
  limits: { ip: number; actor: number; global: number; onboarding: number };
  isOnboarding: boolean;
}): GuardResult & { blockedBy: string | null } {
  const reasons: string[] = [];
  let blockedBy: string | null = null;
  const over = (name: string, used: number, limit: number) => {
    if (limit <= 0) { reasons.push(`${name} limit must be positive`); return; }
    if (used > limit && !blockedBy) blockedBy = name;
  };
  over("ip", input.counts.ip, input.limits.ip);
  over("actor", input.counts.actor, input.limits.actor);
  // Global viral traffic sheds before onboarding: onboarding keeps reserved
  // headroom until global is at 95% (Meta stop point), then it too waits.
  const globalPct = input.limits.global > 0 ? input.counts.global / input.limits.global : 1;
  if (input.isOnboarding) {
    over("onboarding", input.counts.onboarding, input.limits.onboarding);
    if (globalPct >= 0.95 && !blockedBy) blockedBy = "global";
  } else if (globalPct > 1 && !blockedBy) blockedBy = "global";
  if (blockedBy) reasons.push(`rate limited by ${blockedBy} partition`);
  return { ...result(reasons), blockedBy };
}

// 3. Token bucket for writes/onboarding: no 2x fixed-window boundary burst.
export interface BucketState { tokens: number; updatedAtMs: number }
export function tokenBucketConsume(input: {
  state: BucketState; capacity: number; refillPerSec: number; cost?: number; nowMs: number;
}): { allowed: boolean; state: BucketState; retryAfterMs: number } {
  const cost = input.cost ?? 1;
  const elapsedSec = Math.max(0, (input.nowMs - input.state.updatedAtMs) / 1000);
  const tokens = Math.min(input.capacity, input.state.tokens + elapsedSec * input.refillPerSec);
  if (tokens >= cost) {
    return { allowed: true, state: { tokens: tokens - cost, updatedAtMs: input.nowMs }, retryAfterMs: 0 };
  }
  const deficit = cost - tokens;
  return {
    allowed: false,
    state: { tokens, updatedAtMs: input.nowMs },
    retryAfterMs: input.refillPerSec > 0 ? Math.ceil((deficit / input.refillPerSec) * 1000) : Number.MAX_SAFE_INTEGER,
  };
}

// 4. Quota attribution + shed ladder (Meta: slow 75-80%, stop ~95%).
export type ShedCategory =
  | "crawler" | "telemetry" | "polling" | "public-read" | "write" | "onboarding" | "payment-verify";
export const SHED_ORDER: ShedCategory[] = [
  "crawler", "telemetry", "polling", "public-read", "write", "onboarding", "payment-verify",
];
export function quotaAttribution(input: {
  buckets: Record<string, number>; dailyBudget: number;
}): { total: number; usagePct: number; topBucket: string | null; alert: 0 | 50 | 75 | 90 | 95 } {
  const entries = Object.entries(input.buckets);
  const total = entries.reduce((s, [, n]) => s + Math.max(0, n), 0);
  const usagePct = input.dailyBudget > 0 ? (total / input.dailyBudget) * 100 : 100;
  const topBucket = entries.sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const alert = usagePct >= 95 ? 95 : usagePct >= 90 ? 90 : usagePct >= 75 ? 75 : usagePct >= 50 ? 50 : 0;
  return { total, usagePct, topBucket, alert };
}
export function shouldShed(category: ShedCategory, usagePct: number): boolean {
  // Onboarding + payment verify shed last, only at the 95% stop point.
  const threshold: Record<ShedCategory, number> = {
    crawler: 50, telemetry: 50, polling: 75, "public-read": 90,
    write: 90, onboarding: 95, "payment-verify": 95,
  };
  return usagePct >= threshold[category];
}

// 5. Mirror budget: shared, well under 50 RPS/IP; checkpoint pagination.
export const MIRROR_BUDGET_RPS = 20;
export function mirrorRequestPlan(input: {
  rpsUsed: number; limit?: number; checkpoint?: string | null; lagMs?: number;
}): GuardResult & { degraded: boolean; nextCheckpoint: string | null } {
  const reasons: string[] = [];
  if (input.rpsUsed > MIRROR_BUDGET_RPS) reasons.push(`mirror budget exceeded: ${input.rpsUsed} > ${MIRROR_BUDGET_RPS} rps shared cap (public limit 50/IP, not an SLA)`);
  if (input.limit !== undefined && (input.limit < 1 || input.limit > 100))
    reasons.push("mirror page limit must be 1-100");
  return {
    ...result(reasons),
    degraded: (input.lagMs ?? 0) > 30_000,
    nextCheckpoint: input.checkpoint ?? null,
  };
}

// 6. Client contract: jittered backoff, poll cadence, idempotency.
export function jitteredDelayMs(input: {
  attempt: number; baseMs?: number; capMs?: number; retryAfterMs?: number; rand?: () => number;
}): number {
  const base = input.baseMs ?? 1000;
  const cap = input.capMs ?? 60_000;
  const exp = Math.min(cap, base * 2 ** Math.max(0, input.attempt));
  const rand = input.rand ?? Math.random;
  const jittered = Math.floor(exp / 2 + rand() * (exp / 2)); // equal jitter
  return Math.max(jittered, input.retryAfterMs ?? 0);
}
export function pollIntervalMs(rand: () => number = Math.random): number {
  return 60_000 + Math.floor(rand() * 60_000); // 60-120s, desynchronized
}
export function checkIdempotency(input: {
  key: string; payloadHash: string;
  seen: { key: string; payloadHash: string; resultId: string } | null;
}): GuardResult & { replay: boolean; resultId: string | null } {
  const reasons: string[] = [];
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(input.key)) reasons.push("idempotency key must be 8-128 url-safe chars");
  if (!input.payloadHash) reasons.push("payload hash required to bind idempotency key");
  if (input.seen && input.seen.key === input.key && input.seen.payloadHash !== input.payloadHash)
    reasons.push("idempotency key reused with different payload; conflict, do not execute");
  const replay = reasons.length === 0 && !!input.seen && input.seen.key === input.key;
  return { ...result(reasons), replay, resultId: replay ? input.seen!.resultId : null };
}
export function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch || !etag) return false;
  return ifNoneMatch.split(",").map((s) => s.trim().replace(/^W\//, "")).includes(etag.replace(/^W\//, ""));
}
