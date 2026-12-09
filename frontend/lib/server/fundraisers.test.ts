/**
 * Tests for the fundraiser board aggregation (lib/server/fundraisers.ts)
 * with canned deps: goal records + index in the memory KV backend.
 */
import { describe, expect, it } from "vitest";
import { createMemoryKvStore, type KvStore } from "./store";
import {
  FUNDRAISER_INDEX_KEY,
  GOAL_TTL_MS,
  goalKey,
  type FundingGoal,
} from "./goals";
import {
  listFundraisers,
  type FundraiserDeps,
} from "./fundraisers";

const OWNER_A = "0x" + "aa".repeat(20);
const OWNER_B = "0x" + "bb".repeat(20);

function goalRecord(username: string, owner: string, createdAt: string, baselineHbar = 0): FundingGoal {
  return {
    username,
    owner,
    targetHbar: 100,
    title: `${username} fund`,
    baselineHbar,
    createdAt,
    updatedAt: createdAt,
  };
}

async function seed(usernames: string[], goals: Record<string, FundingGoal>) {
  const store = createMemoryKvStore();
  await store.set(FUNDRAISER_INDEX_KEY, JSON.stringify(usernames), GOAL_TTL_MS);
  for (const [u, g] of Object.entries(goals)) {
    await store.set(goalKey(u), JSON.stringify(g), GOAL_TTL_MS);
  }
  return store;
}

function depsFor(store: ReturnType<typeof createMemoryKvStore>, opts?: {
  owners?: Record<string, string | null>;
  raised?: Record<string, number | null>;
  truncated?: Record<string, boolean>;
}): FundraiserDeps {
  return {
    store,
    resolveOwner: async (u: string) => opts?.owners?.[u] ?? null,
    raisedFor: async (a: string) => {
      const v = opts?.raised?.[a.toLowerCase()];
      return {
        raisedHbar: v === undefined ? null : v,
        allTimeTruncated: opts?.truncated?.[a.toLowerCase()] ?? false,
      };
    },
  };
}

describe("listFundraisers", () => {
  it("returns active fundraisers newest first with raised totals", async () => {
    const store = await seed(
      ["alice", "bob"],
      {
        alice: goalRecord("alice", OWNER_A, "2026-09-01T00:00:00.000Z"),
        bob: goalRecord("bob", OWNER_B, "2026-09-10T00:00:00.000Z"),
      },
    );
    const deps = depsFor(store, {
      owners: { alice: OWNER_A, bob: OWNER_B },
      raised: { [OWNER_A]: 25.5, [OWNER_B]: 80 },
    });
    const { fundraisers: list, ok } = await listFundraisers(deps);
    expect(ok).toBe(true);
    expect(list.map((f) => f.username)).toEqual(["bob", "alice"]);
    expect(list[0]).toMatchObject({ title: "bob fund", targetHbar: 100, raisedHbar: 80, owner: OWNER_B });
    expect(list[1]).toMatchObject({ raisedHbar: 25.5, owner: OWNER_A });
  });

  it("completed fundraisers (raised >= target) leave the board", async () => {
    const store = await seed(
      ["funded", "exact", "active"],
      {
        funded: goalRecord("funded", OWNER_A, "2026-09-01T00:00:00.000Z"),
        exact: goalRecord("exact", OWNER_A, "2026-09-02T00:00:00.000Z"),
        active: goalRecord("active", OWNER_B, "2026-09-03T00:00:00.000Z"),
      },
    );
    const deps = depsFor(store, {
      owners: { funded: OWNER_A, exact: OWNER_A, active: OWNER_B },
      raised: { [OWNER_A]: 100, [OWNER_B]: 99.9999 },
    });
    // OWNER_A raised exactly 100 = target 100 → both "funded" and "exact"
    // leave the board; OWNER_B at 99.9999 stays.
    const { fundraisers: list } = await listFundraisers(deps);
    expect(list.map((f) => f.username)).toEqual(["active"]);
  });

  it("skips stale index entries, unresolvable owners, and unreadable totals", async () => {
    const store = await seed(
      ["alice", "stale", "ghost"],
      { alice: goalRecord("alice", OWNER_A, "2026-09-01T00:00:00.000Z") },
    );
    const deps = depsFor(store, {
      owners: { alice: OWNER_A, ghost: null },
      raised: {},
    });
    const { fundraisers: list } = await listFundraisers(deps);
    expect(list.map((f) => f.username)).toEqual(["alice"]);
    // An unreadable total is null, never 0 — the entry stays on the
    // board because completion cannot be proven.
    expect(list[0].raisedHbar).toBeNull();
  });

  it("returns { fundraisers: [], ok: true } when the index is missing", async () => {
    const store = createMemoryKvStore();
    expect(await listFundraisers(depsFor(store))).toEqual({ fundraisers: [], ok: true });
  });

  it("returns ok: false when the index itself cannot be read", async () => {
    // An outage must be distinguishable from an empty board.
    const store = createMemoryKvStore();
    const broken = {
      get: async () => {
        throw new Error("down");
      },
    } as unknown as KvStore;
    const board = await listFundraisers({ ...depsFor(store), store: broken });
    expect(board).toEqual({ fundraisers: [], ok: false });
  });

  it("flags a truncated total instead of silently reporting it short", async () => {
    const store = await seed(
      ["alice"],
      { alice: goalRecord("alice", OWNER_A, "2026-09-01T00:00:00.000Z") },
    );
    const deps = depsFor(store, {
      owners: { alice: OWNER_A },
      raised: { [OWNER_A]: 25.5 },
      truncated: { [OWNER_A]: true },
    });
    const { fundraisers: list } = await listFundraisers(deps);
    expect(list[0].raisedHbar).toBe(25.5);
    expect(list[0].raisedTruncated).toBe(true);
  });

  it("measures progress from the campaign baseline, not all-time", async () => {
    // A second campaign started after 500 all-time HBAR: with 560 all-time
    // now, progress is 60 — not 560 — so it stays on the board and is not
    // instantly "completed".
    const store = await seed(
      ["second"],
      {
        second: goalRecord("second", OWNER_A, "2026-09-12T00:00:00.000Z", 500),
      },
    );
    const deps = depsFor(store, {
      owners: { second: OWNER_A },
      raised: { [OWNER_A]: 560 },
    });
    const { fundraisers: list } = await listFundraisers(deps);
    expect(list.map((f) => f.username)).toEqual(["second"]);
    expect(list[0].raisedHbar).toBe(60);
  });

  it("never throws when deps throw", async () => {
    const store = await seed(["alice"], {
      alice: goalRecord("alice", OWNER_A, "2026-09-01T00:00:00.000Z"),
    });
    const deps: FundraiserDeps = {
      store,
      resolveOwner: async () => { throw new Error("down"); },
      raisedFor: async () => { throw new Error("down"); },
    };
    // Per-entry failures skip the entry; the board itself read fine.
    await expect(listFundraisers(deps)).resolves.toEqual({ fundraisers: [], ok: true });
  });
});
