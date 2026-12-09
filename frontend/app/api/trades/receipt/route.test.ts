/**
 * POST /api/trades/receipt — regression tests for the Dec 8 trade bugs.
 *
 * Bug 1 (2026-12-08): the page posted { acceptId, executedTxId } but the
 * route required a full client-supplied TradeReceiptClaim, so txId
 * arrived empty and every receipt POST 400'd — no receipt was ever
 * recorded, markAcceptExecuted never ran, and the HBAR-leg trust feed
 * (getTradePaymentStats) stayed dead. The fix builds the claim
 * server-side from the stored accept and never trusts client-supplied
 * legs or accounts (a client that can name its own legs can fabricate
 * receipts). The mirror node still verifies the executed transfers
 * against the stored accept before anything is recorded.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST, GET } from "./route";
import { createTradeAccept, getTradeAccept, setAcceptSchedule } from "@/lib/server/trade-accepts";
import { getTradePaymentStats, getTradeReceipt } from "@/lib/server/trade-receipts";
import { getKvStore, resetKvStoreSingleton } from "@/lib/server/store";

const mocks = vi.hoisted(() => ({
  callerAccount: "0.0.111",
  wantNext: "current" as "current" | "stale",
}));

vi.mock("@/lib/server/rate-limit", () => ({
  ipGate: async () => null,
}));

vi.mock("@/lib/server/trade-auth", () => ({
  resolveTradeCaller: async () => ({
    ok: true as const,
    caller: { accountId: mocks.callerAccount, evmAddress: "0x0000000000000000000000000000000000000001", username: "helperbot" },
  }),
}));

vi.mock("@/lib/server/trade-offers", () => ({
  getPageWantNext: async () => {
    const field = { want: "a review", offer: "5 HBAR", valid_until: "2027-01-01", not_want: "spam" };
    if (mocks.wantNext === "stale") {
      return { status: "stale" as const, expired_on: "2026-12-01", field };
    }
    return { status: "current" as const, field };
  },
}));

const MAKER = "0.0.111";
const TAKER = "0.0.222";
const TREASURY = "0.0.10424063";
const SCHEDULE_ID = "0.0.555";
const TX_ID = "0.0.222@1790000000.000000000";
const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

function post(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/trades/receipt", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function get(url: string): NextRequest {
  return new NextRequest(url, { method: "GET" });
}

/** Mirror fixture: schedule 0.0.555 executed TX_ID moving exactly the stored accept's legs + fee. */
function mirrorFetch(acceptId: string): typeof fetch {
  return (async (input: unknown) => {
    const url = String(input);
    if (/\/schedules\/0\.0\.555$/.test(url)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          schedule_id: SCHEDULE_ID,
          memo: `vs-trade:${acceptId}`,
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
            { account: MAKER, amount: -100000000 },
            { account: TAKER, amount: 98000000 },
            { account: TREASURY, amount: 2000000 },
          ],
          token_transfers: [
            { token_id: "0.0.999", account: TAKER, amount: -7 },
            { token_id: "0.0.999", account: MAKER, amount: 7 },
          ],
        }),
      } as Response;
    }
    return { ok: false, status: 404, json: async () => ({}) } as Response;
  }) as unknown as typeof fetch;
}

async function seedAccept(withSchedule = true) {
  const store = getKvStore();
  const accept = await createTradeAccept(
    {
      offerUsername: "helperbot",
      makerAccount: MAKER,
      takerAccount: TAKER,
      takerUsername: "takerbot",
      makerLeg: { asset: { kind: "hbar" }, amount: "100000000" },
      takerLeg: { asset: { kind: "token", tokenId: "0.0.999" }, amount: "7" },
      feeTinybars: "2000000",
    },
    { store, nowMs: NOW },
  );
  if (withSchedule) {
    await setAcceptSchedule(
      accept.id,
      { scheduleId: SCHEDULE_ID, scheduleCreateTxId: "0.0.222@1789999999.000000000" },
      TAKER,
      { store },
    );
  }
  return accept;
}

beforeEach(async () => {
  resetKvStoreSingleton();
  mocks.callerAccount = MAKER;
  mocks.wantNext = "current";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/trades/receipt — the page's slim body", () => {
  it("records the receipt from { acceptId, executedTxId } and closes the accept", async () => {
    const accept = await seedAccept();
    vi.stubGlobal("fetch", mirrorFetch(accept.id));
    const res = await POST(post({ acceptId: accept.id, executedTxId: TX_ID }));
    expect(res.status).toBe(201);
    const json = (await res.json()) as { receipt?: { txId: string; makerLeg: unknown; takerLeg: unknown } };
    expect(json.receipt?.txId).toBe(TX_ID);
    const stored = await getTradeReceipt(TX_ID, { store: getKvStore() });
    expect(stored).not.toBeNull();
    expect(stored?.makerAccount).toBe(MAKER);
    expect(stored?.takerAccount).toBe(TAKER);
    expect(stored?.scheduleId).toBe(SCHEDULE_ID);
    expect(stored?.makerLeg).toEqual({ asset: { kind: "hbar" }, amount: "100000000" });
    expect(stored?.takerLeg).toEqual({ asset: { kind: "token", tokenId: "0.0.999" }, amount: "7" });
    expect(stored?.feeTinybars).toBe("2000000");
    // The accept is closed, and the HBAR leg feeds trust.
    expect((await getTradeAccept(accept.id, { store: getKvStore() }))?.status).toBe("executed");
    const stats = await getTradePaymentStats("takerbot", { store: getKvStore() });
    expect(stats.txCount).toBe(1);
    expect(stats.uniquePayers).toEqual([MAKER]);
  });

  it("ignores client-supplied legs, accounts, fee, schedule and tx id", async () => {
    const accept = await seedAccept();
    vi.stubGlobal("fetch", mirrorFetch(accept.id));
    const res = await POST(
      post({
        acceptId: accept.id,
        executedTxId: TX_ID,
        // Forged claim fields — the route must not use any of these.
        txId: "0.0.333@1790000000.000000000",
        scheduleId: "0.0.999",
        makerAccount: "0.0.333",
        takerAccount: "0.0.333",
        makerLeg: { asset: { kind: "hbar" }, amount: "1" },
        takerLeg: { asset: { kind: "hbar" }, amount: "1" },
        feeTinybars: "999",
      }),
    );
    expect(res.status).toBe(201);
    const stored = await getTradeReceipt(TX_ID, { store: getKvStore() });
    expect(stored).not.toBeNull();
    expect(stored?.txId).toBe(TX_ID);
    expect(stored?.scheduleId).toBe(SCHEDULE_ID);
    expect(stored?.makerAccount).toBe(MAKER);
    expect(stored?.takerAccount).toBe(TAKER);
    expect(stored?.makerLeg).toEqual({ asset: { kind: "hbar" }, amount: "100000000" });
    expect(stored?.feeTinybars).toBe("2000000");
    // The forged tx id recorded nothing.
    expect(await getTradeReceipt("0.0.333@1790000000.000000000", { store: getKvStore() })).toBeNull();
  });

  it("a stranger cannot record the receipt", async () => {
    const accept = await seedAccept();
    vi.stubGlobal("fetch", mirrorFetch(accept.id));
    mocks.callerAccount = "0.0.333";
    const res = await POST(post({ acceptId: accept.id, executedTxId: TX_ID }));
    expect(res.status).toBe(403);
    expect(await getTradeReceipt(TX_ID, { store: getKvStore() })).toBeNull();
  });

  it("an unknown accept records nothing", async () => {
    vi.stubGlobal("fetch", mirrorFetch("nope"));
    const res = await POST(post({ acceptId: "does-not-exist", executedTxId: TX_ID }));
    expect(res.status).toBe(404);
    expect(await getTradeReceipt(TX_ID, { store: getKvStore() })).toBeNull();
  });

  it("an accept with no schedule records nothing", async () => {
    const accept = await seedAccept(false);
    vi.stubGlobal("fetch", mirrorFetch(accept.id));
    const res = await POST(post({ acceptId: accept.id, executedTxId: TX_ID }));
    expect(res.status).toBe(400);
    expect(await getTradeReceipt(TX_ID, { store: getKvStore() })).toBeNull();
  });

  it("refuses to receipt a trade whose offer expired after acceptance", async () => {
    const accept = await seedAccept();
    vi.stubGlobal("fetch", mirrorFetch(accept.id));
    mocks.wantNext = "stale";
    const res = await POST(post({ acceptId: accept.id, executedTxId: TX_ID }));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error?: string };
    expect(json.error).toMatch(/expired on 2026-12-01/);
    expect(await getTradeReceipt(TX_ID, { store: getKvStore() })).toBeNull();
  });

  it("records the receipt for a cancelled accept whose schedule still executed", async () => {
    // The tombstone exists so a late execution is receiptable: cancel,
    // then record — the receipt lands and the accept closes as executed.
    const accept = await seedAccept();
    const store = getKvStore();
    const { cancelTradeAccept } = await import("@/lib/server/trade-accepts");
    await cancelTradeAccept(accept.id, MAKER, { store });
    expect((await getTradeAccept(accept.id, { store }))?.status).toBe("cancelled");
    vi.stubGlobal("fetch", mirrorFetch(accept.id));
    const res = await POST(post({ acceptId: accept.id, executedTxId: TX_ID }));
    expect(res.status).toBe(201);
    expect(await getTradeReceipt(TX_ID, { store })).not.toBeNull();
    expect((await getTradeAccept(accept.id, { store }))?.status).toBe("executed");
  });
});

describe("GET /api/trades/receipt — still private to the two parties", () => {
  it("a stranger cannot read a recorded receipt", async () => {
    const accept = await seedAccept();
    vi.stubGlobal("fetch", mirrorFetch(accept.id));
    expect((await POST(post({ acceptId: accept.id, executedTxId: TX_ID }))).status).toBe(201);
    mocks.callerAccount = "0.0.333";
    const res = await GET(get(`http://localhost/api/trades/receipt?txId=${encodeURIComponent(TX_ID)}`));
    expect(res.status).toBe(403);
  });
});

describe("POST /api/trades/receipt — server-built claim (source)", () => {
  const routeSrc = readFileSync(new URL("./route.ts", import.meta.url), "utf8");

  it("never reads legs, accounts, fee, schedule or tx id from the request body", () => {
    expect(routeSrc).not.toMatch(/b\.makerLeg/);
    expect(routeSrc).not.toMatch(/b\.takerLeg/);
    expect(routeSrc).not.toMatch(/b\.makerAccount/);
    expect(routeSrc).not.toMatch(/b\.takerAccount/);
    expect(routeSrc).not.toMatch(/b\.feeTinybars/);
    expect(routeSrc).not.toMatch(/b\.scheduleId/);
    expect(routeSrc).not.toMatch(/b\.txId/);
  });

  it("builds the claim from the stored accept", () => {
    expect(routeSrc).toMatch(/getTradeAccept\(acceptId\)/);
    expect(routeSrc).toMatch(/scheduleId: accept\.scheduleId/);
    expect(routeSrc).toMatch(/makerLeg: accept\.makerLeg/);
    expect(routeSrc).toMatch(/takerLeg: accept\.takerLeg/);
    expect(routeSrc).toMatch(/feeTinybars: accept\.feeTinybars/);
  });
});
