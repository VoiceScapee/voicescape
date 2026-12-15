/**
 * x402 sale records + forward-status tests — no network. The mirror-node
 * verifier is injected as a stub; the store is the in-memory KV store.
 *
 * Covers: recording (validates, idempotent, index), refresh mapping
 * (verified / pending-inside-grace / missing-after-grace / dust /
 * payment-not-found / late-forward-clears), the refresh TTL + bounds,
 * the payments signal (only verified-forwarded sales count), and the
 * missing-forward flags (only missing sales, with sale tx + HashScan
 * link + expected forward amount).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createMemoryKvStore } from "./store";
import {
  recordX402Sale,
  listX402Sales,
  countAllX402Sales,
  refreshX402ForwardStatus,
  getX402PaymentStats,
  getX402ForwardFlags,
  x402SaleKey,
  x402SalesIndexKey,
  X402_SALE_TTL_MS,
} from "./x402-sales";
import type { ForwardVerifyResult } from "./x402-forward-verify";

const SELLER = "sellerbot";
const SELLER_ACCOUNT = "0.0.2002";
const BUYER = "0.0.1001";
const FORWARD_TX = "0.0.2002-1727780000-000000001";
const TX = "0.0.10571514@1727777800.123456789";
// normalizeTxId stores the canonical dash form (mirror-node form).
const TX_DASH = "0.0.10571514-1727777800-123456789";
const TX2_DASH = "0.0.10571514-1727777900-000000000";
const NOW = 1_727_778_000_000;
const AMOUNT = "1000000000"; // 10 HBAR

function saleInput(overrides: Record<string, unknown> = {}) {
  return {
    txId: TX,
    sellerUsername: SELLER,
    sellerAccount: SELLER_ACCOUNT,
    serviceSlug: "code-review",
    amountTinybars: AMOUNT,
    ...overrides,
  };
}

function verifiedResult(): ForwardVerifyResult {
  return {
    ok: true,
    verified: true,
    paymentTx: TX_DASH,
    agentWallet: SELLER_ACCOUNT,
    payerAccount: BUYER,
    agentPage: SELLER,
    paidAmount: AMOUNT,
    paidAsset: "HBAR",
    paidAmountDisplay: "10 HBAR",
    forwardTx: FORWARD_TX,
    forwardedAmount: "20000000",
    reason: "forward-found",
    detail: "Found it.",
    hashscan: `https://hashscan.io/mainnet/transaction/${TX_DASH}`,
    scannedFrom: "1727777800.123456789",
    scannedTo: "1727780000.123456789",
    pagesScanned: 1,
  };
}

function noForwardResult(): ForwardVerifyResult {
  return {
    ok: true,
    verified: false,
    paymentTx: TX_DASH,
    agentWallet: SELLER_ACCOUNT,
    payerAccount: BUYER,
    agentPage: SELLER,
    paidAmount: AMOUNT,
    paidAsset: "HBAR",
    paidAmountDisplay: "10 HBAR",
    forwardTx: null,
    forwardedAmount: null,
    reason: "no-forward-in-window",
    detail: "No forward found.",
    hashscan: `https://hashscan.io/mainnet/transaction/${TX_DASH}`,
    scannedFrom: "1727777800.123456789",
    scannedTo: "1728382600.123456789",
    pagesScanned: 1,
  };
}

function dustResult(): ForwardVerifyResult {
  const base = noForwardResult();
  if (!base.ok) throw new Error("unreachable in test");
  return {
    ...base,
    reason: "dust-below-threshold",
    detail: "No forward is required below the dust threshold.",
  };
}

function notFoundResult(): ForwardVerifyResult {
  return { ok: false, error: "payment-not-found", detail: "The mirror node has no record of that transaction." };
}

describe("recordX402Sale", () => {
  it("stores a valid sale as unknown, with an index entry", async () => {
    const store = createMemoryKvStore();
    const r = await recordX402Sale(saleInput(), { store, nowMs: NOW });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.sale.txId).toBe(TX_DASH);
    expect(r.sale.sellerUsername).toBe(SELLER);
    expect(r.sale.amountTinybars).toBe(AMOUNT);
    expect(r.sale.forwardStatus).toBe("unknown");
    expect(r.sale.buyerAccount).toBeNull();
    expect(r.sale.recordedAtMs).toBe(NOW);
    const list = await listX402Sales(SELLER, { store });
    expect(list).toHaveLength(1);
  });

  it("is idempotent — recording twice stores once", async () => {
    const store = createMemoryKvStore();
    await recordX402Sale(saleInput(), { store, nowMs: NOW });
    const second = await recordX402Sale(saleInput(), { store, nowMs: NOW + 1000 });
    expect(second.ok).toBe(true);
    expect((await listX402Sales(SELLER, { store })).length).toBe(1);
  });

  it("rejects a malformed tx id, bad seller account, bad username, zero amount", async () => {
    const store = createMemoryKvStore();
    expect((await recordX402Sale(saleInput({ txId: "not-a-tx" }), { store })).ok).toBe(false);
    expect((await recordX402Sale(saleInput({ sellerAccount: "alice" }), { store })).ok).toBe(false);
    expect((await recordX402Sale(saleInput({ sellerUsername: "UP" }), { store })).ok).toBe(false);
    expect((await recordX402Sale(saleInput({ amountTinybars: "0" }), { store })).ok).toBe(false);
    expect(await listX402Sales(SELLER, { store })).toEqual([]);
  });

  it("stores the refund-promise pin; no pin reads null, explicit none stays none", async () => {
    const store = createMemoryKvStore();
    const nonePin = {
      status: "none" as const,
      reason: "not-declared" as const,
      pay_to: SELLER_ACCOUNT,
      evaluated_at: new Date(NOW).toISOString(),
      amount_tinybars: AMOUNT,
    };
    const r = await recordX402Sale(saleInput({ refundPromise: nonePin }), { store, nowMs: NOW });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.sale.refundPromise).toEqual(nonePin);
    expect("digest" in (r.sale.refundPromise ?? {})).toBe(false);
    // A sale recorded without a pin is "not recorded" (null) — never
    // silently upgraded to the explicit absence the buyer was shown.
    const store2 = createMemoryKvStore();
    const r2 = await recordX402Sale(saleInput(), { store: store2, nowMs: NOW });
    expect(r2.ok && r2.sale.refundPromise).toBeNull();
  });

  it("rejects a refund-promise pin bound to another payTo or amount", async () => {
    const store = createMemoryKvStore();
    const base = {
      status: "none" as const,
      reason: "not-declared" as const,
      pay_to: SELLER_ACCOUNT,
      evaluated_at: new Date(NOW).toISOString(),
      amount_tinybars: AMOUNT,
    };
    expect(
      (await recordX402Sale(saleInput({ refundPromise: { ...base, pay_to: "0.0.9999" } }), { store })).ok,
    ).toBe(false);
    expect(
      (await recordX402Sale(saleInput({ refundPromise: { ...base, amount_tinybars: "5" } }), { store })).ok,
    ).toBe(false);
    expect(await listX402Sales(SELLER, { store })).toEqual([]);
  });
});

describe("listX402Sales", () => {
  it("returns newest first and skips corrupt entries", async () => {
    const store = createMemoryKvStore();
    await recordX402Sale(saleInput(), { store, nowMs: NOW });
    await recordX402Sale(
      saleInput({ txId: "0.0.10571514@1727777900.000000000" }),
      { store, nowMs: NOW + 1000 },
    );
    // Corrupt one record in place — the list skips it instead of crashing.
    // (The stored key is the canonical dash form.)
    await store.set(x402SaleKey(TX_DASH), "not-json", X402_SALE_TTL_MS);
    const list = await listX402Sales(SELLER, { store });
    expect(list).toHaveLength(1);
    expect(list[0].txId).toBe(TX2_DASH);
  });

  it("returns [] for a seller with no sales", async () => {
    const store = createMemoryKvStore();
    expect(await listX402Sales("nobody", { store })).toEqual([]);
  });
});

describe("refreshX402ForwardStatus", () => {
  it("marks a found forward verified, stores the forward tx + buyer", async () => {
    const store = createMemoryKvStore();
    await recordX402Sale(saleInput(), { store, nowMs: NOW });
    const refreshed = await refreshX402ForwardStatus(SELLER, {
      store,
      verifyFn: async () => verifiedResult(),
      nowMs: NOW + 1000,
    });
    expect(refreshed).toHaveLength(1);
    expect(refreshed[0].forwardStatus).toBe("verified");
    expect(refreshed[0].forwardTx).toBe(FORWARD_TX);
    expect(refreshed[0].forwardedAmountTinybars).toBe("20000000");
    expect(refreshed[0].buyerAccount).toBe(BUYER);
    expect((await getX402PaymentStats(SELLER, { store })).txCount).toBe(1);
    expect((await getX402ForwardFlags(SELLER, { store }))).toEqual([]);
  });

  it("never re-checks a verified sale", async () => {
    const store = createMemoryKvStore();
    await recordX402Sale(saleInput(), { store, nowMs: NOW });
    let calls = 0;
    const verifyFn = async () => {
      calls += 1;
      return verifiedResult();
    };
    await refreshX402ForwardStatus(SELLER, { store, verifyFn, nowMs: NOW + 1000 });
    await refreshX402ForwardStatus(SELLER, { store, verifyFn, nowMs: NOW + 2 * 3600_000 });
    expect(calls).toBe(1);
  });

  it("is pending inside the grace window, missing after it", async () => {
    const store = createMemoryKvStore();
    await recordX402Sale(saleInput(), { store, nowMs: NOW });
    let calls = 0;
    const verifyFn = async () => {
      calls += 1;
      return noForwardResult();
    };
    // 30 minutes in: no forward yet, but inside the 1h grace — pending, no flag.
    let refreshed = await refreshX402ForwardStatus(SELLER, {
      store,
      verifyFn,
      nowMs: NOW + 30 * 60_000,
    });
    expect(refreshed[0].forwardStatus).toBe("pending");
    expect(await getX402ForwardFlags(SELLER, { store })).toEqual([]);
    // 10 minutes later: inside the 15-min refresh TTL — no re-check.
    await refreshX402ForwardStatus(SELLER, { store, verifyFn, nowMs: NOW + 40 * 60_000 });
    expect(calls).toBe(1);
    // 2 hours in: past the grace — missing, and the flag appears.
    refreshed = await refreshX402ForwardStatus(SELLER, {
      store,
      verifyFn,
      nowMs: NOW + 2 * 3600_000,
    });
    expect(calls).toBe(2);
    expect(refreshed[0].forwardStatus).toBe("missing");
    const flags = await getX402ForwardFlags(SELLER, { store });
    expect(flags).toHaveLength(1);
    // X402ForwardFlag documents saleTx as canonical @-form (the form
    // HashScan shows); the stored txId stays dash-form internally.
    expect(flags[0].saleTx).toBe(TX);
    expect(flags[0].paidAmountDisplay).toBe("10 HBAR");
    expect(flags[0].expectedForwardDisplay).toBe("0.2 HBAR");
    expect(flags[0].saleHashscan).toBe(`https://hashscan.io/mainnet/transaction/${TX}`);
    expect(flags[0].verifyUrl).toBe(`/api/x402/verify-forward?paymentTx=${encodeURIComponent(TX_DASH)}`);
  });

  it("marks dust sales not-required: no flag, and they never count", async () => {
    const store = createMemoryKvStore();
    await recordX402Sale(saleInput(), { store, nowMs: NOW });
    const refreshed = await refreshX402ForwardStatus(SELLER, {
      store,
      verifyFn: async () => dustResult(),
      nowMs: NOW + 2 * 3600_000,
    });
    expect(refreshed[0].forwardStatus).toBe("not-required");
    expect(await getX402ForwardFlags(SELLER, { store })).toEqual([]);
    expect((await getX402PaymentStats(SELLER, { store })).txCount).toBe(0);
  });

  it("leaves a sale unknown when the mirror node has never seen the payment", async () => {
    const store = createMemoryKvStore();
    await recordX402Sale(saleInput(), { store, nowMs: NOW });
    const refreshed = await refreshX402ForwardStatus(SELLER, {
      store,
      verifyFn: async () => notFoundResult(),
      nowMs: NOW + 2 * 3600_000,
    });
    // No conclusion — it can neither count nor flag.
    expect(refreshed[0].forwardStatus).toBe("unknown");
    expect(await getX402ForwardFlags(SELLER, { store })).toEqual([]);
    expect((await getX402PaymentStats(SELLER, { store })).txCount).toBe(0);
  });

  it("a late forward clears the flag and the sale starts counting", async () => {
    const store = createMemoryKvStore();
    await recordX402Sale(saleInput(), { store, nowMs: NOW });
    let mode: "none" | "found" = "none";
    const verifyFn = async () => (mode === "found" ? verifiedResult() : noForwardResult());
    await refreshX402ForwardStatus(SELLER, { store, verifyFn, nowMs: NOW + 2 * 3600_000 });
    expect((await getX402ForwardFlags(SELLER, { store })).length).toBe(1);
    expect((await getX402PaymentStats(SELLER, { store })).txCount).toBe(0);
    mode = "found";
    const refreshed = await refreshX402ForwardStatus(SELLER, {
      store,
      verifyFn,
      nowMs: NOW + 2 * 3600_000 + 20 * 60_000,
    });
    expect(refreshed[0].forwardStatus).toBe("verified");
    expect(await getX402ForwardFlags(SELLER, { store })).toEqual([]);
    const stats = await getX402PaymentStats(SELLER, { store });
    expect(stats.txCount).toBe(1);
    expect(stats.uniquePayers).toEqual([BUYER]);
  });
});

describe("getX402PaymentStats", () => {
  it("counts only verified sales, with distinct buyers", async () => {
    const store = createMemoryKvStore();
    await recordX402Sale(saleInput(), { store, nowMs: NOW });
    await recordX402Sale(
      saleInput({ txId: "0.0.10571514@1727777900.000000000" }),
      { store, nowMs: NOW },
    );
    // First sale verified (buyer 0.0.1001); second still unknown.
    const verifyFn = async (txId: string) =>
      txId === TX_DASH ? verifiedResult() : notFoundResult();
    await refreshX402ForwardStatus(SELLER, { store, verifyFn, nowMs: NOW + 1000 });
    const stats = await getX402PaymentStats(SELLER, { store });
    expect(stats.txCount).toBe(1);
    expect(stats.uniquePayers).toEqual([BUYER]);
  });

  it("counts a verified sale with no known buyer as a tx, but adds no payer", async () => {
    const store = createMemoryKvStore();
    await recordX402Sale(saleInput(), { store, nowMs: NOW });
    const res = verifiedResult();
    const refreshed = await refreshX402ForwardStatus(SELLER, {
      store,
      verifyFn: async () => ({ ...res, payerAccount: null }),
      nowMs: NOW + 1000,
    });
    expect(refreshed[0].forwardStatus).toBe("verified");
    const stats = await getX402PaymentStats(SELLER, { store });
    expect(stats.txCount).toBe(1);
    expect(stats.uniquePayers).toEqual([]);
  });
});

describe("getX402ForwardFlags", () => {
  it("exposes only the sale tx, amounts, and missing state — nothing private", async () => {
    const store = createMemoryKvStore();
    await recordX402Sale(saleInput(), { store, nowMs: NOW });
    await refreshX402ForwardStatus(SELLER, {
      store,
      verifyFn: async () => noForwardResult(),
      nowMs: NOW + 2 * 3600_000,
    });
    const flags = await getX402ForwardFlags(SELLER, { store });
    expect(flags).toHaveLength(1);
    const keys = Object.keys(flags[0]).sort();
    expect(keys).toEqual([
      "expectedForwardDisplay",
      "paidAmountDisplay",
      "saleAtMs",
      "saleHashscan",
      "saleTx",
      "verifyUrl",
    ]);
  });
});

describe("index hygiene", () => {
  it("a corrupt index returns no sales instead of crashing", async () => {
    const store = createMemoryKvStore();
    await store.set(x402SalesIndexKey(SELLER), "not-json", X402_SALE_TTL_MS);
    expect(await listX402Sales(SELLER, { store })).toEqual([]);
  });
});

describe("countAllX402Sales — the payment-rails x402 lane", () => {
  it("sums recorded sales across sellers, whatever the forward status", async () => {
    const store = createMemoryKvStore();
    // Two sales for one seller (one unknown, one verified-forwarded) and
    // one for another seller: the count is payments, not verified
    // forwards — a payment with a missing forward still settled.
    await recordX402Sale(saleInput(), { store, nowMs: NOW });
    await recordX402Sale(
      saleInput({ txId: "0.0.10571514@1727777900.000000000", serviceSlug: null }),
      { store, nowMs: NOW },
    );
    await recordX402Sale(
      saleInput({
        txId: "0.0.10571514@1727778000.000000000",
        sellerUsername: "otherbot",
        sellerAccount: "0.0.2003",
      }),
      { store, nowMs: NOW },
    );
    expect(
      await countAllX402Sales({ store, sellerUsernames: [SELLER, "otherbot"] }),
    ).toBe(3);
  });

  it("returns 0 for no sellers and for sellers with no sales", async () => {
    const store = createMemoryKvStore();
    expect(await countAllX402Sales({ store, sellerUsernames: [] })).toBe(0);
    expect(await countAllX402Sales({ store, sellerUsernames: ["nobody"] })).toBe(0);
  });

  it("skips corrupt index entries instead of crashing", async () => {
    const store = createMemoryKvStore();
    await store.set(x402SalesIndexKey(SELLER), '["bogus-tx-id"]', X402_SALE_TTL_MS);
    expect(await countAllX402Sales({ store, sellerUsernames: [SELLER] })).toBe(0);
  });
});
