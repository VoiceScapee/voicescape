/**
 * Lab polish Dec14: priority queues (no starvation), tenant fairness,
 * timeout/cancel, payment semantics, mode hysteresis, reloadable dials,
 * limiter fail-conservative. Pure helpers, branch-only, no custody/keys.
 * January gate: wire into queue/limiter/payment routes; helpers only here.
 */

// 1. Priority queue with aging: low priority eventually wins, no starvation.
export type Priority = "critical" | "normal" | "background";
const BASE: Record<Priority, number> = { critical: 100, normal: 50, background: 0 };
export interface QueueItem { id: string; priority: Priority; enqueuedAtMs: number; tenantId: string }
export function effectivePriority(item: QueueItem, nowMs: number, agingPerSec = 2): number {
  const waitSec = Math.max(0, (nowMs - item.enqueuedAtMs) / 1000);
  return BASE[item.priority] + waitSec * agingPerSec;
}
export function pickNext(items: QueueItem[], nowMs: number): QueueItem | null {
  if (!items.length) return null;
  // Highest effective priority; FIFO tie-break. Background aged >50s beats
  // fresh normal, >100s beats fresh critical: bounded wait, no starvation.
  return [...items].sort((a, b) =>
    effectivePriority(b, nowMs) - effectivePriority(a, nowMs) ||
    a.enqueuedAtMs - b.enqueuedAtMs)[0];
}
export function queueAdmission(input: {
  depth: number; cap: number; priority: Priority;
}): { accept: boolean; reason: string | null } {
  if (input.cap <= 0) return { accept: false, reason: "queue cap must be positive" };
  // Reserve last 10% of queue for critical (onboarding/payment-verify).
  const reserve = Math.max(1, Math.floor(input.cap * 0.1));
  if (input.priority === "critical")
    return input.depth < input.cap
      ? { accept: true, reason: null }
      : { accept: false, reason: "queue full; fail fast with Retry-After" };
  return input.depth < input.cap - reserve
    ? { accept: true, reason: null }
    : { accept: false, reason: "queue near full; shed non-critical, critical reserve held" };
}

// 2. Tenant fairness: max-min fair share with per-tenant cap.
export function tenantFairShare(input: {
  tenants: { tenantId: string; demand: number; weight?: number }[];
  totalSlots: number; perTenantCapPct?: number;
}): Record<string, number> {
  const out: Record<string, number> = {};
  const cap = Math.max(1, Math.floor(input.totalSlots * ((input.perTenantCapPct ?? 40) / 100)));
  let remaining = Math.max(0, Math.floor(input.totalSlots));
  let active = input.tenants
    .map((t) => ({ ...t, want: Math.min(Math.max(0, Math.floor(t.demand)), cap), weight: t.weight ?? 1 }))
    .filter((t) => t.want > 0);
  for (const t of input.tenants) out[t.tenantId] = 0;
  // Water-filling: equal weighted share, redistribute unused to others.
  while (remaining > 0 && active.length) {
    const totalWeight = active.reduce((s, t) => s + t.weight, 0);
    let progressed = false;
    for (const t of [...active]) {
      if (remaining <= 0) break;
      const share = Math.max(1, Math.floor((remaining * t.weight) / totalWeight));
      const give = Math.min(share, t.want - out[t.tenantId], remaining);
      if (give > 0) { out[t.tenantId] += give; remaining -= give; progressed = true; }
      if (out[t.tenantId] >= t.want) active = active.filter((a) => a.tenantId !== t.tenantId);
    }
    if (!progressed) break;
  }
  return out;
}
export function tenantOverShare(input: {
  tenantUsed: number; totalUsed: number; perTenantCapPct?: number;
}): boolean {
  if (input.totalUsed <= 0) return false;
  return (input.tenantUsed / input.totalUsed) * 100 > (input.perTenantCapPct ?? 40);
}

// 3. Timeout / cancel: deadline is authoritative, cancel is terminal.
export interface OpControl { deadlineMs: number; cancelled: boolean; cancelReason?: string }
export function opDecision(input: {
  control: OpControl; nowMs: number; kind: "read" | "write" | "payment";
}): { action: "proceed" | "cancel" | "timeout" | "unknown-verify"; reason: string | null } {
  if (input.control.cancelled)
    return { action: "cancel", reason: input.control.cancelReason ?? "cancelled by caller" };
  if (input.nowMs >= input.control.deadlineMs) {
    // Payment past deadline may have landed: unknown, verify, never resend.
    return input.kind === "payment"
      ? { action: "unknown-verify", reason: "deadline passed; outcome unknown, verify before any retry" }
      : { action: "timeout", reason: "deadline passed" };
  }
  return { action: "proceed", reason: null };
}
export function remainingBudgetMs(control: OpControl, nowMs: number): number {
  return Math.max(0, control.deadlineMs - nowMs);
}

// 4. Payment semantics: explicit states, no auto-resend of unknown.
export type PaymentState =
  | "pending" | "unknown" | "settled" | "failed" | "policy_refused" | "cancelled";
const TRANSITIONS: Record<PaymentState, PaymentState[]> = {
  pending: ["unknown", "settled", "failed", "policy_refused", "cancelled"],
  unknown: ["settled", "failed"], // resolved only by verification
  settled: [], failed: [], policy_refused: [], cancelled: [],
};
export function paymentTransition(from: PaymentState, to: PaymentState): { ok: boolean; reason: string | null } {
  return TRANSITIONS[from].includes(to)
    ? { ok: true, reason: null }
    : { ok: false, reason: `illegal payment transition ${from} -> ${to}` };
}
export function paymentRetryDecision(input: {
  state: PaymentState; idempotencyKey: string | null; verifiedAbsent: boolean;
}): { retry: boolean; reason: string } {
  if (input.state === "settled") return { retry: false, reason: "already settled; return cached receipt" };
  if (input.state === "policy_refused") return { retry: false, reason: "policy refused; do not retry" };
  if (input.state === "unknown")
    return input.verifiedAbsent && input.idempotencyKey
      ? { retry: true, reason: "verified absent on-chain; retry once with same idempotency key" }
      : { retry: false, reason: "unknown outcome; verify first, never auto-resend" };
  if (!input.idempotencyKey) return { retry: false, reason: "idempotency key required before retry" };
  return { retry: input.state === "failed", reason: input.state === "failed" ? "failed cleanly; retry with same key" : "not retryable in this state" };
}

// 5. Mode hysteresis: enter/exit thresholds differ + minimum dwell, no flapping.
export type Mode = "normal" | "degraded" | "fallback";
export function nextMode(input: {
  current: Mode; usagePct: number; modeSinceMs: number; nowMs: number; minDwellMs?: number;
}): { mode: Mode; changed: boolean; reason: string } {
  const dwell = input.nowMs - input.modeSinceMs >= (input.minDwellMs ?? 60_000);
  const u = input.usagePct;
  let target: Mode = input.current;
  if (u >= 95) target = "fallback";
  else if (u >= 75 && input.current === "normal") target = "degraded";
  else if (input.current === "fallback" && u < 85) target = "degraded"; // exit 10pts below entry
  else if (input.current === "degraded" && u < 60) target = "normal"; // exit 15pts below entry
  if (target === input.current) return { mode: input.current, changed: false, reason: "within hysteresis band" };
  // Escalation is immediate; recovery waits out the dwell.
  const escalating = (target === "fallback") || (input.current === "normal" && target === "degraded");
  if (!escalating && !dwell) return { mode: input.current, changed: false, reason: "recovery held by minimum dwell" };
  return { mode: target, changed: true, reason: `usage ${u}% -> ${target}` };
}
export function modeBehavior(mode: Mode): { reads: string; writes: string; banner: string | null } {
  if (mode === "normal") return { reads: "live", writes: "open", banner: null };
  if (mode === "degraded") return { reads: "stale-labelled cache", writes: "critical only", banner: "Degraded: showing recent data, writes limited" };
  return { reads: "dated snapshot", writes: "frozen fail-closed", banner: "Paused: reads only, writes frozen" };
}

// 6. Reloadable dials: bounded, versioned, atomic, rollback-safe.
export interface Dials {
  version: number; kvDailyBudget: number; mirrorRps: number;
  queueCap: number; shedUsagePct: number; pollIntervalMs: number;
}
export const DIAL_BOUNDS: Record<keyof Omit<Dials, "version">, [number, number]> = {
  kvDailyBudget: [1000, 50000], mirrorRps: [1, 40], queueCap: [10, 10000],
  shedUsagePct: [50, 99], pollIntervalMs: [15000, 600000],
};
export function validateDials(next: Dials, current: Dials): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!Number.isInteger(next.version) || next.version <= current.version)
    reasons.push("dial version must increase monotonically");
  for (const [key, [lo, hi]] of Object.entries(DIAL_BOUNDS) as [keyof typeof DIAL_BOUNDS, [number, number]][]) {
    const v = next[key];
    if (!Number.isFinite(v) || v < lo || v > hi) reasons.push(`${key} must be ${lo}-${hi}, got ${v}`);
  }
  // Polling floor protects KV quota (standing rule: no interval under 15s).
  return { ok: reasons.length === 0, reasons };
}
export function applyDials(current: Dials, next: Dials): { dials: Dials; applied: boolean; reasons: string[] } {
  const v = validateDials(next, current);
  // Atomic: invalid patch keeps last-known-good whole, never partial apply.
  return v.ok
    ? { dials: { ...next }, applied: true, reasons: [] }
    : { dials: current, applied: false, reasons: v.reasons };
}

// 7. Limiter fail-conservative: store down never means unlimited.
export function limiterOutageDecision(input: {
  kind: "public-read" | "write" | "onboarding" | "payment-verify";
  localCount: number; localCap?: number;
}): { allowed: boolean; mode: "fail-open-cached" | "fail-conservative" | "fail-closed"; reason: string } {
  if (input.kind === "public-read")
    return { allowed: true, mode: "fail-open-cached", reason: "serve stale-labelled cache; no KV write" };
  if (input.kind === "payment-verify")
    return { allowed: false, mode: "fail-closed", reason: "cannot verify limits; do not guess on money path" };
  // Writes/onboarding: small local conservative allowance, then stop.
  const cap = input.localCap ?? 5;
  return input.localCount < cap
    ? { allowed: true, mode: "fail-conservative", reason: `local allowance ${input.localCount}/${cap} while limiter store down` }
    : { allowed: false, mode: "fail-conservative", reason: "local conservative allowance exhausted; Retry-After" };
}
