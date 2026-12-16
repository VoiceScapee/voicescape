/**
 * Global Upstash daily command-budget guard (G16/M9) — unit tests.
 *
 * No network: the counter lives in a memory KvStore; the counting
 * wrapper is exercised through the real getKvStore() singleton.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  BUDGET_FLUSH_EVERY_COMMANDS,
  budgetCommandsKey,
  budgetDay,
  createMemoryKvStore,
  getKvStore,
  resetKvStoreSingleton,
} from "./store";
import {
  budgetShedBody,
  budgetWriteShed,
  budgetUnknownBody,
  checkBudget,
  dailyCommandBudget,
  getBudgetState,
  resetBudgetLogLatch,
} from "./budget-guard";

beforeEach(() => {
  resetKvStoreSingleton();
  resetBudgetLogLatch();
});

/** Seed the shared counter with `batches` flushes (each = 100 commands). */
async function seedBatches(batches: number, day = budgetDay()): Promise<void> {
  // Set the raw batch count directly: seeding through incr() would
  // itself trip the counting wrapper's flush and inflate the total.
  await getKvStore().set(budgetCommandsKey(day), String(batches), 48 * 60 * 60_000);
}

describe("dailyCommandBudget", () => {
  it("defaults to 16,000/day (500K/month ÷ 30, rounded down)", () => {
    expect(dailyCommandBudget({})).toBe(16_000);
  });

  it("honors UPSTASH_DAILY_COMMAND_BUDGET", () => {
    expect(dailyCommandBudget({ UPSTASH_DAILY_COMMAND_BUDGET: "5000" })).toBe(5000);
  });

  it("ignores a non-numeric override", () => {
    expect(dailyCommandBudget({ UPSTASH_DAILY_COMMAND_BUDGET: "lots" })).toBe(16_000);
  });
});

describe("getBudgetState levels", () => {
  it("ok below 80% of budget", async () => {
    await seedBatches(127); // 12,700 of 16,000
    const state = await getBudgetState();
    expect(state.used).toBe(12_700);
    expect(state.budget).toBe(16_000);
    expect(state.level).toBe("ok");
  });

  it("shed-telemetry at 80% of budget", async () => {
    await seedBatches(128); // 12,800 of 16,000
    const state = await getBudgetState();
    expect(state.level).toBe("shed-telemetry");
  });

  it("shed-writes at 100% of budget", async () => {
    await seedBatches(160); // 16,000 of 16,000
    const state = await getBudgetState();
    expect(state.level).toBe("shed-writes");
  });

  it("throws when the store is unreachable (callers fail closed)", async () => {
    const throwing = createMemoryKvStore();
    throwing.get = async () => {
      throw new Error("store down");
    };
    await expect(getBudgetState(throwing)).rejects.toThrow("store down");
  });
});

describe("checkBudget", () => {
  it("sheds telemetry only at the 80% level", async () => {
    await seedBatches(128);
    const res = await checkBudget();
    expect(res.shedTelemetry).toBe(true);
    expect(res.shedWrites).toBe(false);
    expect(res.state?.level).toBe("shed-telemetry");
  });

  it("sheds both tiers at 100%", async () => {
    await seedBatches(160);
    const res = await checkBudget();
    expect(res.shedTelemetry).toBe(true);
    expect(res.shedWrites).toBe(true);
  });

  it("fails closed on an unreadable budget: both tiers shed, no state", async () => {
    const throwing = createMemoryKvStore();
    throwing.get = async () => {
      throw new Error("store down");
    };
    const res = await checkBudget(throwing);
    expect(res).toEqual({ shedTelemetry: true, shedWrites: true, state: null });
  });
});

describe("shed bodies name the budget", () => {
  it("budgetShedBody carries used/budget/level/reset in plain words", async () => {
    await seedBatches(160);
    const state = await getBudgetState();
    const body = budgetShedBody(state, "telemetry");
    expect(String(body.error)).toMatch(/daily usage budget reached/);
    expect(String(body.error)).toMatch(/16,000/);
    expect(String(body.error)).toMatch(/telemetry paused until/);
    expect(body.budget).toMatchObject({ used: 16_000, budget: 16_000, level: "shed-writes" });
  });

  it("budgetUnknownBody still names the budget instead of faking success", () => {
    const body = budgetUnknownBody("telemetry");
    expect(String(body.error)).toMatch(/daily usage budget could not be checked/);
  });
});

describe("store counting wrapper", () => {
  it("flushes one batch per 100 counted commands", async () => {
    const kv = getKvStore();
    for (let i = 0; i < 250; i++) {
      await kv.get("budget-test:key");
    }
    // Flushes are fire-and-forget — let the microtasks land.
    await new Promise((r) => setTimeout(r, 25));
    const raw = await kv.get(budgetCommandsKey(budgetDay()));
    expect(raw).toBe("2"); // 200 counted, 50 still pending in-process
    expect(BUDGET_FLUSH_EVERY_COMMANDS).toBe(100);
  });
});

describe("budgetWriteShed (low-value write gate, Jan stay-up)", () => {
  it("passes under budget, sheds 503 + Retry-After + code at budget", async () => {
    expect(await budgetWriteShed("likes")).toBeNull();
    resetBudgetLogLatch();
    await seedBatches(160); // 16,000 = full daily budget
    const shed = await budgetWriteShed("likes");
    expect(shed?.status).toBe(503);
    expect(Number(shed?.headers.get("Retry-After"))).toBeGreaterThanOrEqual(60);
    const body = await shed!.json();
    expect(body.code).toBe("BUDGET_SHED");
    expect(body.error).toContain("likes paused");
  });
});
