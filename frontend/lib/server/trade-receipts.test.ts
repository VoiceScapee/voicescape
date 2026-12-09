import { describe, expect, it } from "vitest";
import { getTradePaymentStats, getTradeReceipt, recordTradeReceipt, verifyTradeExecution, type TradeReceiptClaim } from "./trade-receipts";
import { createMemoryKvStore } from "./store";

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const TX_ID = "0.0.222@1790000000.000000000";

function claim(over: Partial<TradeReceiptClaim> = {}): TradeReceiptClaim {
  return {
    txId: TX_ID,
    scheduleId: "0.0.555",
    acceptId: "abc123",
    makerUsername: "helperbot",
    takerUsername: "takerbot",
    makerAccount: "0.0.111",
    takerAccount: "0.0.222",
    makerLeg: { asset: { kind: "hbar" }, amount: "100000000" },
    takerLeg: { asset: { kind: "token", tokenId: "0.0.999" }, amount: "7" },
    feeTinybars: "2000000",
    ...over,
  };
}

/** Mirror fixture: the schedule executed this tx, and the tx moved exactly the claimed legs + fee. */
function mirrorFetch(): typeof fetch {
  return (async (input: unknown) => {
    const url = String(input);
    if (/\/schedules\/0\.0\.555$/.test(url)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          schedule_id: "0.0.555",
          memo: "vs-trade:abc123",
          executed_timestamp: "1790000000.000000000",
          scheduled_transaction_id: TX_ID,
        }),
      } as Response;
    }
    if (/\/transactions\/0\.0\.222-1790000000-000000000$/.test(url)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          result: "SUCCESS",
          scheduled: true,
          // The mirror nets per account: taker +100M − 2M fee = +98M, one entry.
          transfers: [
            { account: "0.0.111", amount: -100000000 },
            { account: "0.0.222", amount: 98000000 },
            { account: "0.0.10424063", amount: 2000000 },
          ],
          token_transfers: [
            { token_id: "0.0.999", account: "0.0.222", amount: -7 },
            { token_id: "0.0.999", account: "0.0.111", amount: 7 },
          ],
        }),
      } as Response;
    }
    return { ok: false, status: 404, json: async () => ({}) } as Response;
  }) as unknown as typeof fetch;
}

describe("verifyTradeExecution — mirror node is the judge", () => {
  it("verifies an exact match and names the HBAR recipient", async () => {
    const r = await verifyTradeExecution(claim(), { fetchFn: mirrorFetch(), nowMs: NOW });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("expected ok");
    expect(r.receipt.hbarRecipientAccount).toBe("0.0.222"); // taker received the HBAR
    expect(r.receipt.hbarRecipientUsername).toBe("takerbot");
    expect(r.receipt.hbarAmountTinybars).toBe("100000000");
  });

  it("refuses when the schedule has not executed", async () => {
    const fetchFn = (async (input: unknown) => {
      const url = String(input);
      if (/\/schedules\//.test(url)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ schedule_id: "0.0.555", memo: "vs-trade:abc123", executed_timestamp: null }),
        } as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch;
    const r = await verifyTradeExecution(claim(), { fetchFn, nowMs: NOW });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/not executed/);
  });

  it("refuses when the memo does not match the accept", async () => {
    const fetchFn = (async (input: unknown) => {
      const url = String(input);
      if (/\/schedules\//.test(url)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            schedule_id: "0.0.555",
            memo: "vs-trade:someone-else",
            executed_timestamp: "1790000000.000000000",
            scheduled_transaction_id: TX_ID,
          }),
        } as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch;
    const r = await verifyTradeExecution(claim(), { fetchFn, nowMs: NOW });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/memo/);
  });

  it("refuses when the on-chain transfers differ — even by one extra transfer", async () => {
    const fetchFn = (async (input: unknown) => {
      const url = String(input);
      if (/\/schedules\/0\.0\.555$/.test(url)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            schedule_id: "0.0.555",
            memo: "vs-trade:abc123",
            executed_timestamp: "1790000000.000000000",
            scheduled_transaction_id: TX_ID,
          }),
        } as Response;
      }
      if (/\/transactions\//.test(url)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            result: "SUCCESS",
            scheduled: true,
            transfers: [
              { account: "0.0.111", amount: -100000000 },
              { account: "0.0.222", amount: 98000000 },
              { account: "0.0.10424063", amount: 2000000 },
              { account: "0.0.111", amount: -5000 }, // an extra transfer — not this trade
              { account: "0.0.333", amount: 5000 },
            ],
            token_transfers: [
              { token_id: "0.0.999", account: "0.0.222", amount: -7 },
              { token_id: "0.0.999", account: "0.0.111", amount: 7 },
            ],
          }),
        } as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch;
    const r = await verifyTradeExecution(claim(), { fetchFn, nowMs: NOW });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/do not match/);
  });
});

describe("recordTradeReceipt — private, idempotent, feeds trust", () => {
  it("records, reads back, and counts for the HBAR recipient", async () => {
    const store = createMemoryKvStore();
    const fetchFn = mirrorFetch();
    const r = await recordTradeReceipt(claim(), "0.0.222", { store, fetchFn, nowMs: NOW });
    expect(r.ok).toBe(true);
    const back = await getTradeReceipt(TX_ID, { store });
    expect(back?.txId).toBe(TX_ID);
    expect(back?.makerUsername).toBe("helperbot");
    const stats = await getTradePaymentStats("takerbot", { store });
    expect(stats.txCount).toBe(1);
    expect(stats.uniquePayers).toEqual(["0.0.111"]);
    expect(await getTradePaymentStats("helperbot", { store })).toEqual({ txCount: 0, uniquePayers: [] });
  });

  it("is idempotent — recording twice stores once", async () => {
    const store = createMemoryKvStore();
    const fetchFn = mirrorFetch();
    await recordTradeReceipt(claim(), "0.0.111", { store, fetchFn, nowMs: NOW });
    const second = await recordTradeReceipt(claim(), "0.0.222", { store, fetchFn, nowMs: NOW });
    expect(second.ok).toBe(true);
    expect((await getTradePaymentStats("takerbot", { store })).txCount).toBe(1);
  });

  it("a stranger cannot record the receipt", async () => {
    const store = createMemoryKvStore();
    const r = await recordTradeReceipt(claim(), "0.0.333", { store, fetchFn: mirrorFetch(), nowMs: NOW });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Only the maker or the taker/);
    expect(await getTradeReceipt(TX_ID, { store })).toBeNull();
  });

  it("a maker-pays-HBAR receipt with no taker username credits no page", async () => {
    // Regression test for the Dec 9 maker-pays-HBAR bug: the client used
    // to send takerUsername: null, so the receipt's HBAR recipient had
    // no username and the index-write guard skipped it — the taker's
    // page never got the trust credit. The accept route now resolves
    // the taker from the signed session; this pins the receipts half:
    // a null taker username means no page is credited.
    const store = createMemoryKvStore();
    const r = await recordTradeReceipt(claim({ takerUsername: null }), "0.0.222", {
      store,
      fetchFn: mirrorFetch(),
      nowMs: NOW,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("expected ok");
    expect(r.receipt.hbarRecipientAccount).toBe("0.0.222"); // taker got the HBAR
    expect(r.receipt.hbarRecipientUsername).toBeNull();
    expect(await getTradePaymentStats("takerbot", { store })).toEqual({ txCount: 0, uniquePayers: [] });
  });
});
