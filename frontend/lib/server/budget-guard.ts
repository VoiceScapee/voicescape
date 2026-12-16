/**
 * Global Upstash daily command-budget guard (G16/M9).
 *
 * The audit found no code tracking total commands/day, shedding load,
 * or alerting — `usage-telemetry.ts` is counters only — while Nov 30
 * hit 469,119/500,000 on the Upstash free tier (500K commands/month).
 * This module is the guard, built on the two existing patterns and
 * nothing else:
 *
 * - Counting: `lib/server/store.ts` wraps the shared KvStore in a
 *   counting wrapper — one flush command per 100 counted calls, stored
 *   in the shared daily key `vs:budget:commands:<UTC day>`. No second
 *   tracking system, no new service.
 * - Shedding: two levels, in the audit's order — telemetry first,
 *   then the lowest-value writes. A shed request gets a plain 503
 *   naming the budget, never a fake success.
 * - Alerting: no new alerting service (per the branch brief). The
 *   founder-gated /api/admin/usage dashboard carries the budget state,
 *   and the server logs once per process when a shed level is entered.
 *
 * Budget math: 500,000 commands/month ÷ 30 days ≈ 16,666/day. The
 * default daily budget is 16,000, leaving headroom for the counting
 * approximation (see store.ts — PEXPIRE on fresh keys and SCAN+DEL
 * loops cost extra provider commands the wrapper counts as one).
 * Override with UPSTASH_DAILY_COMMAND_BUDGET. The counter itself
 * undercounts by at most 99 unflushed commands per instance per
 * process lifetime, so the guard sheds early rather than late.
 *
 * Fail-closed: when the counter cannot be read (store down), callers
 * treat the budget as unknown and SHED — `isTelemetryShed` /
 * `isWritesShed` return true on error. A store outage already 503s
 * the limiters, so shedding telemetry on top of that costs nothing
 * and can never silently burn budget.
 */

import {
  BUDGET_FLUSH_EVERY_COMMANDS,
  budgetCommandsKey,
  budgetDay,
  getKvStore,
  type KvStore,
} from "./store";
import { quotaLimitFromEnv } from "./quota";

/** Default daily command budget (500K/month ÷ 30, rounded down). */
export const DEFAULT_DAILY_COMMAND_BUDGET = 16_000;
/** Fraction of the budget at which telemetry shedding starts. */
export const SHED_TELEMETRY_FRACTION = 0.8;
/** Env override for the daily budget. */
export const DAILY_COMMAND_BUDGET_ENV = "UPSTASH_DAILY_COMMAND_BUDGET";

export type BudgetLevel = "ok" | "shed-telemetry" | "shed-writes";

export interface BudgetState {
  /** Approximate commands used today (UTC), per the shared counter. */
  used: number;
  /** Daily budget that applied. */
  budget: number;
  /** Shedding level. */
  level: BudgetLevel;
  /** UTC day the counter belongs to. */
  day: string;
  /** ISO-8601 of the next UTC midnight, when the budget resets. */
  resetsAt: string;
}

export function dailyCommandBudget(
  env: Record<string, string | undefined> = process.env,
): number {
  return quotaLimitFromEnv(DAILY_COMMAND_BUDGET_ENV, DEFAULT_DAILY_COMMAND_BUDGET, env);
}

export function nextUtcMidnightIso(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  d.setUTCHours(24, 0, 0, 0);
  return d.toISOString();
}

function levelFor(used: number, budget: number): BudgetLevel {
  if (used >= budget) return "shed-writes";
  if (used >= budget * SHED_TELEMETRY_FRACTION) return "shed-telemetry";
  return "ok";
}

/**
 * Read the shared daily counter and compute the budget state.
 * Throws when the store is unreachable — callers decide, and the
 * `is*Shed` helpers below fail closed (shed) on that throw.
 */
export async function getBudgetState(
  kv: KvStore = getKvStore(),
  env: Record<string, string | undefined> = process.env,
  nowMs: number = Date.now(),
): Promise<BudgetState> {
  const day = budgetDay(new Date(nowMs));
  const budget = dailyCommandBudget(env);
  const raw = await kv.get(budgetCommandsKey(day));
  const batches = parseInt(raw ?? "0", 10) || 0;
  const used = batches * BUDGET_FLUSH_EVERY_COMMANDS;
  return {
    used,
    budget,
    level: levelFor(used, budget),
    day,
    resetsAt: nextUtcMidnightIso(nowMs),
  };
}

/**
 * One budget check for a route: returns both shed flags and the state
 * (for the honest 503 body). When the counter cannot be read the
 * budget is unknown and BOTH flags are true — fail closed: an
 * unreadable budget sheds rather than burns. A store outage already
 * 503s the limiters, so shedding on top of that costs nothing.
 */
export type BudgetCheck = {
  shedTelemetry: boolean;
  shedWrites: boolean;
  state: BudgetState | null;
};

/* The check itself is a KV read, so an uncached check on every write
 * would burn the budget it protects. Cache the verdict in-process
 * (30s known, 5s unknown) and coalesce concurrent checks. */
const BUDGET_CACHE_OK_MS = 30_000;
const BUDGET_CACHE_UNKNOWN_MS = 5_000;
let budgetCache: { atMs: number; ttlMs: number; value: BudgetCheck } | null = null;
let budgetInflight: Promise<BudgetCheck> | null = null;

export async function checkBudget(
  kv: KvStore = getKvStore(),
  env: Record<string, string | undefined> = process.env,
): Promise<BudgetCheck> {
  const now = Date.now();
  if (budgetCache && now - budgetCache.atMs < budgetCache.ttlMs) return budgetCache.value;
  if (budgetInflight) return budgetInflight;
  budgetInflight = (async (): Promise<BudgetCheck> => {
    try {
      const state = await getBudgetState(kv, env);
      logLevelOnce(state);
      const value = {
        shedTelemetry: state.level !== "ok",
        shedWrites: state.level === "shed-writes",
        state,
      };
      budgetCache = { atMs: Date.now(), ttlMs: BUDGET_CACHE_OK_MS, value };
      return value;
    } catch {
      const value = { shedTelemetry: true, shedWrites: true, state: null };
      budgetCache = { atMs: Date.now(), ttlMs: BUDGET_CACHE_UNKNOWN_MS, value };
      return value;
    } finally {
      budgetInflight = null;
    }
  })();
  return budgetInflight;
}

/**
 * Gate for low-value writes (likes/bookmarks/reposts/follows/telemetry):
 * returns a ready 503 Response when the daily budget is spent or
 * unreadable, else null. Posting, sign-in and payments are NOT gated
 * here — they keep the last headroom and fail closed on their own KV
 * paths. Retry-After points at the budget reset (RFC 9110), so honest
 * clients back off instead of polling a shed endpoint.
 */
export async function budgetWriteShed(what: string): Promise<Response | null> {
  const budget = await checkBudget();
  if (!budget.shedWrites) return null;
  const retryAfter = budget.state
    ? Math.max(60, Math.ceil((Date.parse(budget.state.resetsAt) - Date.now()) / 1000))
    : 300;
  return Response.json(
    {
      ...(budget.state ? budgetShedBody(budget.state, what) : budgetUnknownBody(what)),
      code: "BUDGET_SHED",
    },
    { status: 503, headers: { "Retry-After": String(retryAfter) } },
  );
}

/** Plain-words 503 body for a shed request — names the budget, never fakes success. */
export function budgetShedBody(state: BudgetState, what: string): Record<string, unknown> {
  return {
    error: `daily usage budget reached (${state.used.toLocaleString("en-US")} of ${state.budget.toLocaleString("en-US")} commands used) — ${what} paused until ${state.resetsAt}`,
    budget: { used: state.used, budget: state.budget, level: state.level, resetsAt: state.resetsAt },
  };
}

/** Plain-words 503 body when the budget itself cannot be read — still names the budget, still no fake success. */
export function budgetUnknownBody(what: string): Record<string, unknown> {
  return {
    error: `daily usage budget could not be checked — ${what} paused until the budget can be verified`,
  };
}

/** Log once per process when a shed level is entered (the alert surface, minus a new service). */
let lastLoggedLevel: BudgetLevel | null = null;
export function logLevelOnce(state: BudgetState): void {
  if (state.level === "ok" || state.level === lastLoggedLevel) return;
  lastLoggedLevel = state.level;
  const msg =
    `[budget-guard] daily command budget ${state.level}: ` +
    `${state.used.toLocaleString("en-US")} of ${state.budget.toLocaleString("en-US")} commands used ` +
    `(day ${state.day}, resets ${state.resetsAt})`;
  if (state.level === "shed-writes") console.error(msg);
  else console.warn(msg);
}

/** Test helper: reset the once-per-process log latch. */
export function resetBudgetLogLatch(): void {
  lastLoggedLevel = null;
  budgetCache = null;
  budgetInflight = null;
}
