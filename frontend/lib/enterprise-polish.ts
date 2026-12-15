/**
 * Enterprise polish Dec14 (Lab): trust tiers, secret inventory/rotation
 * drill, MCP side-effect contracts, dual-control red lines, per-tenant
 * kill switch/toggles, correlated audit timeline, Turso migration
 * rollback guard. Pure helpers, branch-only, no custody/keys.
 * January gate: wire into routes; helpers only here.
 */

// 1. Trust tiers: evidence-based, never opaque score alone.
export type TrustTier = "unknown" | "new" | "emerging" | "established" | "trusted";
export interface TrustEvidence {
  settledPayments: number; distinctPayers: number; repeatPayers: number;
  failedPayments: number; policyRefused: number; accountAgeDays: number;
  walletClaimed: boolean; flaggedUnforwarded: number;
}
export function trustTier(e: TrustEvidence): { tier: TrustTier; reasons: string[] } {
  const reasons: string[] = [];
  if (e.settledPayments <= 0 || e.distinctPayers <= 0) {
    reasons.push("no settled evidence; empty reads unknown, not zero-trust");
    return { tier: "unknown", reasons };
  }
  const attempted = e.settledPayments + e.failedPayments;
  const successRate = attempted > 0 ? e.settledPayments / attempted : 0;
  if (e.flaggedUnforwarded > 0) reasons.push("unforwarded payments flagged; tier capped at emerging");
  if (!e.walletClaimed) reasons.push("free self-asserted identity; tier capped at emerging");
  const capEmerging = e.flaggedUnforwarded > 0 || !e.walletClaimed;
  let tier: TrustTier = "new";
  if (e.settledPayments >= 5 && e.distinctPayers >= 3) tier = "emerging";
  if (e.settledPayments >= 25 && e.distinctPayers >= 10 && e.repeatPayers >= 2 && successRate >= 0.9 && e.accountAgeDays >= 30) tier = "established";
  if (e.settledPayments >= 100 && e.distinctPayers >= 25 && e.repeatPayers >= 10 && successRate >= 0.95 && e.accountAgeDays >= 90) tier = "trusted";
  if (capEmerging && (tier === "established" || tier === "trusted")) tier = "emerging";
  reasons.push(`denominators: ${e.settledPayments} settled / ${attempted} attempted, ${e.distinctPayers} payers, ${e.repeatPayers} repeat`);
  return { tier, reasons };
}
export function tierAllows(tier: TrustTier, action: "post" | "list" | "sell" | "high-value"): boolean {
  const rank: Record<TrustTier, number> = { unknown: 0, new: 1, emerging: 2, established: 3, trusted: 4 };
  const need = { post: 0, list: 1, sell: 2, "high-value": 3 }[action];
  return rank[tier] >= need;
}

// 2. Secret inventory / rotation drill: names only, never values.
export interface SecretEntry {
  name: string; kind: "api-key" | "hmac" | "token" | "webhook" | "other";
  owner: string; createdAtMs: number; lastRotatedAtMs: number;
  rotationDays: number; canMoveFunds: boolean;
}
export function secretInventoryCheck(entries: SecretEntry[], nowMs: number): {
  ok: boolean; overdue: string[]; redLines: string[]; dueSoon: string[];
} {
  const overdue: string[] = [], redLines: string[] = [], dueSoon: string[] = [];
  for (const s of entries) {
    if (s.canMoveFunds) redLines.push(`${s.name}: server secret can move funds — forbidden, no server key ever`);
    if (!s.owner) redLines.push(`${s.name}: no owner`);
    const ageDays = (nowMs - s.lastRotatedAtMs) / 86_400_000;
    if (ageDays > s.rotationDays) overdue.push(s.name);
    else if (ageDays > s.rotationDays * 0.8) dueSoon.push(s.name);
  }
  return { ok: redLines.length === 0 && overdue.length === 0, overdue, redLines, dueSoon };
}
export function rotationDrill(input: {
  secretName: string; stepsDone: string[]; oldRevoked: boolean; verifiedNew: boolean;
}): { complete: boolean; missing: string[] } {
  const required = ["issue-new", "deploy-new", "verify-new", "revoke-old", "audit-log"];
  const missing = required.filter((s) => !input.stepsDone.includes(s));
  if (!input.oldRevoked && !missing.includes("revoke-old")) missing.push("revoke-old");
  if (!input.verifiedNew && !missing.includes("verify-new")) missing.push("verify-new");
  return { complete: missing.length === 0, missing };
}

// 3. MCP side-effect contracts: every tool declares effects.
export type SideEffect = "none" | "read" | "write" | "payment" | "external";
export interface McpToolContract {
  name: string; sideEffect: SideEffect; idempotent: boolean;
  requiresAuth: boolean; requiresWalletSignature: boolean;
  rateLimitPerMin: number; timeoutMs: number;
}
export function mcpContractCheck(t: McpToolContract): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  if (!/^[a-z][a-z0-9_]*$/.test(t.name)) problems.push("name must be snake_case");
  if ((t.sideEffect === "write" || t.sideEffect === "payment" || t.sideEffect === "external") && !t.idempotent)
    problems.push("side-effecting tool must be idempotent or carry idempotency key");
  if (t.sideEffect === "payment" && !t.requiresWalletSignature)
    problems.push("payment tool must require wallet signature; server never signs");
  if (t.sideEffect !== "none" && t.sideEffect !== "read" && !t.requiresAuth)
    problems.push("write/payment/external tool must require auth");
  if (t.rateLimitPerMin <= 0) problems.push("rate limit required");
  if (t.timeoutMs <= 0 || t.timeoutMs > 30_000) problems.push("timeout must be 1..30000ms");
  return { ok: problems.length === 0, problems };
}
export function mcpCallDecision(input: {
  contract: McpToolContract; authenticated: boolean; walletSigned: boolean;
  idempotencyKey?: string; callsThisMinute: number;
}): { allow: boolean; code: string | null; retryable: boolean } {
  const c = input.contract;
  if (c.requiresAuth && !input.authenticated) return { allow: false, code: "AUTH_REQUIRED", retryable: false };
  if (c.requiresWalletSignature && !input.walletSigned) return { allow: false, code: "WALLET_SIGNATURE_REQUIRED", retryable: false };
  if ((c.sideEffect === "write" || c.sideEffect === "payment") && !input.idempotencyKey)
    return { allow: false, code: "IDEMPOTENCY_KEY_REQUIRED", retryable: false };
  if (input.callsThisMinute >= c.rateLimitPerMin) return { allow: false, code: "RATE_LIMITED", retryable: true };
  return { allow: true, code: null, retryable: false };
}

// 4. Dual-control red lines: two distinct humans for dangerous ops.
export type RedLineOp =
  | "treasury-move" | "fee-change" | "contract-upgrade" | "kill-switch-off"
  | "secret-rotation" | "data-delete" | "trust-formula-change" | "normal";
export function dualControlDecision(input: {
  op: RedLineOp; approvals: { approverId: string; atMs: number }[];
  nowMs: number; windowMs?: number;
}): { allow: boolean; reason: string | null } {
  if (input.op === "normal") return { allow: true, reason: null };
  const window = input.windowMs ?? 3_600_000;
  const fresh = input.approvals.filter((a) => input.nowMs - a.atMs <= window && a.atMs <= input.nowMs);
  const distinct = new Set(fresh.map((a) => a.approverId));
  if (distinct.size < 2)
    return { allow: false, reason: `${input.op} needs 2 distinct approvers within window; have ${distinct.size}` };
  return { allow: true, reason: null };
}

// 5. Per-tenant kill switch / toggles.
export interface TenantToggles {
  tenantId: string; writesEnabled: boolean; paymentsEnabled: boolean;
  listingsEnabled: boolean; reason?: string;
}
export function tenantGate(input: {
  toggles: TenantToggles | null; action: "read" | "write" | "payment" | "list";
  globalKillSwitch: boolean;
}): { allow: boolean; reason: string | null } {
  if (input.action === "read") return { allow: true, reason: null }; // reads survive
  if (input.globalKillSwitch) return { allow: false, reason: "global kill switch on; writes paused, reads stale-labelled" };
  const t = input.toggles;
  if (!t) return { allow: true, reason: null };
  if (input.action === "write" && !t.writesEnabled) return { allow: false, reason: t.reason ?? "tenant writes disabled" };
  if (input.action === "payment" && !t.paymentsEnabled) return { allow: false, reason: t.reason ?? "tenant payments disabled" };
  if (input.action === "list" && !t.listingsEnabled) return { allow: false, reason: t.reason ?? "tenant listings disabled" };
  return { allow: true, reason: null };
}

// 6. Correlated audit timeline: one correlation id, ordered, gaps flagged.
export interface AuditEvent {
  correlationId: string; seq: number; atMs: number; actorId: string;
  kind: string; detailHash: string;
}
export function auditTimeline(events: AuditEvent[], correlationId: string): {
  ordered: AuditEvent[]; gaps: number[]; duplicates: number[]; timeBackwards: boolean;
} {
  const mine = events.filter((e) => e.correlationId === correlationId)
    .sort((a, b) => a.seq - b.seq);
  const gaps: number[] = [], duplicates: number[] = [];
  let timeBackwards = false;
  for (let i = 0; i < mine.length; i++) {
    if (i > 0) {
      if (mine[i].seq === mine[i - 1].seq) duplicates.push(mine[i].seq);
      if (mine[i].atMs < mine[i - 1].atMs) timeBackwards = true;
      for (let s = mine[i - 1].seq + 1; s < mine[i].seq; s++) gaps.push(s);
    }
  }
  return { ordered: mine, gaps, duplicates, timeBackwards };
}

// 7. Turso migration rollback guard: KV truth until proven, rollback ready.
export function tursoMigrationGuard(input: {
  kvCount: number; tursoCount: number; mismatched: number;
  dualWriteDays: number; rollbackTested: boolean; exportFreshHours: number;
}): { cutoverAllowed: boolean; rollbackReady: boolean; blockers: string[] } {
  const blockers: string[] = [];
  if (input.kvCount !== input.tursoCount) blockers.push(`count mismatch KV ${input.kvCount} vs Turso ${input.tursoCount}`);
  if (input.mismatched > 0) blockers.push(`${input.mismatched} mismatched rows; reconcile first`);
  if (input.dualWriteDays < 7) blockers.push("dual-write soak <7 days");
  if (!input.rollbackTested) blockers.push("rollback not tested");
  if (input.exportFreshHours > 24 * 7) blockers.push("weekly export stale");
  return {
    cutoverAllowed: blockers.length === 0,
    rollbackReady: input.rollbackTested && input.exportFreshHours <= 24 * 7,
    blockers,
  };
}
export function tursoRollbackDecision(input: {
  errorRatePct: number; lagSeconds: number; mismatched: number;
}): { rollback: boolean; reason: string | null } {
  if (input.errorRatePct >= 5) return { rollback: true, reason: "error rate >=5%; roll back to KV truth" };
  if (input.lagSeconds > 300) return { rollback: true, reason: "replication lag >5m; roll back to KV truth" };
  if (input.mismatched > 0) return { rollback: true, reason: "row mismatch after cutover; roll back, reconcile" };
  return { rollback: false, reason: null };
}
