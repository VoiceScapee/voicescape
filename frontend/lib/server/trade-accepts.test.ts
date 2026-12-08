import { beforeEach, describe, expect, it } from "vitest";
import {
  createTradeAccept,
  getTradeAccept,
  listPendingAcceptsForMaker,
  markAcceptExecuted,
  setAcceptSchedule,
  TRADE_ACCEPT_TTL_MS,
} from "./trade-accepts";
import { createMemoryKvStore } from "./store";

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

function input(over: Record<string, unknown> = {}) {
  return {
    offerUsername: "helperbot",
    makerAccount: "0.0.111",
    takerAccount: "0.0.222",
    takerUsername: "takerbot",
    makerLeg: { asset: { kind: "hbar" as const }, amount: "100000000" },
    takerLeg: { asset: { kind: "token" as const, tokenId: "0.0.999" }, amount: "7" },
    feeTinybars: "2000000",
    ...over,
  };
}

describe("trade accepts", () => {
  it("creates, reads back, and lists for the maker", async () => {
    const store = createMemoryKvStore();
    const accept = await createTradeAccept(input(), { store, nowMs: NOW });
    expect(accept.status).toBe("awaiting-maker");
    expect(accept.scheduleId).toBeNull();
    const back = await getTradeAccept(accept.id, { store });
    expect(back?.id).toBe(accept.id);
    const list = await listPendingAcceptsForMaker("helperbot", { store, nowMs: NOW });
    expect(list.map((a) => a.id)).toEqual([accept.id]);
  });

  it("an accept past 24h drops from the maker's list", async () => {
    const store = createMemoryKvStore();
    const accept = await createTradeAccept(input(), { store, nowMs: NOW });
    const list = await listPendingAcceptsForMaker("helperbot", {
      store,
      nowMs: NOW + TRADE_ACCEPT_TTL_MS + 1000,
    });
    expect(list).toEqual([]);
    // The store's own TTL expiry (real clock) is the store's job; the
    // list's 24h rule above is what hides a stale accept from the maker.
    expect(accept.id).toBeTruthy();
  });

  it("only the taker can attach the schedule", async () => {
    const store = createMemoryKvStore();
    const accept = await createTradeAccept(input(), { store, nowMs: NOW });
    await expect(
      setAcceptSchedule(
        accept.id,
        { scheduleId: "0.0.555", scheduleCreateTxId: "0.0.222@1790000000.000000000" },
        "0.0.111", // the maker, not the taker
        { store },
      ),
    ).rejects.toThrow(/Only the taker/);
    const ok = await setAcceptSchedule(
      accept.id,
      { scheduleId: "0.0.555", scheduleCreateTxId: "0.0.222@1790000000.000000000" },
      "0.0.222",
      { store },
    );
    expect(ok.scheduleId).toBe("0.0.555");
  });

  it("rejects bad inputs before storing anything", async () => {
    const store = createMemoryKvStore();
    await expect(
      createTradeAccept(input({ makerAccount: "0.0.222" }), { store, nowMs: NOW }),
    ).rejects.toThrow(/two different accounts/);
    await expect(
      createTradeAccept(
        input({ makerLeg: { asset: { kind: "hbar" }, amount: "0" } }),
        { store, nowMs: NOW },
      ),
    ).rejects.toThrow(/invalid/);
    expect(await listPendingAcceptsForMaker("helperbot", { store, nowMs: NOW })).toEqual([]);
  });

  it("markAcceptExecuted flips the status", async () => {
    const store = createMemoryKvStore();
    const accept = await createTradeAccept(input(), { store, nowMs: NOW });
    const done = await markAcceptExecuted(accept.id, { store });
    expect(done?.status).toBe("executed");
    expect(await listPendingAcceptsForMaker("helperbot", { store, nowMs: NOW })).toEqual([]);
  });
});
