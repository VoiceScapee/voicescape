/**
 * x402 badge-award + delivery-gate tests (AER-1, Dec 10 2026).
 * The Tips-contract log scan cannot see x402 sales — they emit no
 * PurchaseCompleted event — so the enrichment and the delivery gate
 * consult the recorded x402 sales, each re-verified against the
 * mirror node at check time (never trusted from the KV record alone).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordX402Sale } from "../x402-sales";

const SALE_TX = "0.0.10857765@1765365600.000000000";
const SELLER = "0.0.10860063";
const BUYER = "0.0.10857765";
const BACON_ALIAS = "0x0c243aae85131bf396d3fc4c6005a0f885bd7734";
const AMOUNT = "20704761";

function pad(addr: string): string {
  return `0x${addr.toLowerCase().replace(/^0x/, "").padStart(64, "0")}`;
}

function longZero(account: string): string {
  return `0x${BigInt(account.split(".")[2]).toString(16).padStart(40, "0")}`;
}

describe("x402PurchasesForBuyer", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("awards the badge from a verified x402 sale (log scan sees nothing)", async () => {
    const { x402PurchasesForBuyer, walletTopicForms } = await import("./badges");
    const topics = await walletTopicForms(BUYER);
    const check = await x402PurchasesForBuyer(topics, {
      listSales: async () => [
        {
          txId: SALE_TX,
          sellerUsername: "bacon-the-dino",
          sellerAccount: SELLER,
          serviceSlug: null,
          listingId: "bacon-badge",
          amountTinybars: AMOUNT,
          asset: "HBAR",
          buyerAccount: null,
          recordedAtMs: Date.now(),
          forwardStatus: "unknown",
          forwardTx: null,
          forwardedAmountTinybars: null,
          forwardCheckedAtMs: 0,
          refundPromise: null,
        },
      ],
      verifyPayment: async () => ({
        ok: true as const,
        payer: BUYER,
        amountTinybars: AMOUNT,
        consensusTimestamp: "1765365600.000000000",
      }),
    });
    expect(check.baconBadge).toBe(true);
    expect(check.count).toBe(1);
    expect(topics.has(pad(longZero(BUYER)))).toBe(true);
  });

  it("awards nothing when the mirror does not verify the payment", async () => {
    const { x402PurchasesForBuyer, walletTopicForms } = await import("./badges");
    const topics = await walletTopicForms(BUYER);
    const check = await x402PurchasesForBuyer(topics, {
      listSales: async () => [
        {
          txId: SALE_TX,
          sellerUsername: "bacon-the-dino",
          sellerAccount: SELLER,
          serviceSlug: null,
          listingId: "bacon-badge",
          amountTinybars: AMOUNT,
          asset: "HBAR",
          buyerAccount: null,
          recordedAtMs: Date.now(),
          forwardStatus: "unknown",
          forwardTx: null,
          forwardedAmountTinybars: null,
          forwardCheckedAtMs: 0,
          refundPromise: null,
        },
      ],
      verifyPayment: async () => ({ ok: false as const, reason: "not found", retryable: true }),
    });
    expect(check.baconBadge).toBe(false);
    expect(check.count).toBe(0);
  });

  it("awards nothing when the payer is a different wallet", async () => {
    const { x402PurchasesForBuyer, walletTopicForms } = await import("./badges");
    const topics = await walletTopicForms(BUYER);
    const check = await x402PurchasesForBuyer(topics, {
      listSales: async () => [
        {
          txId: SALE_TX,
          sellerUsername: "bacon-the-dino",
          sellerAccount: SELLER,
          serviceSlug: null,
          listingId: "bacon-badge",
          amountTinybars: AMOUNT,
          asset: "HBAR",
          buyerAccount: null,
          recordedAtMs: Date.now(),
          forwardStatus: "unknown",
          forwardTx: null,
          forwardedAmountTinybars: null,
          forwardCheckedAtMs: 0,
          refundPromise: null,
        },
      ],
      verifyPayment: async () => ({
        ok: true as const,
        payer: "0.0.99999999",
        amountTinybars: AMOUNT,
        consensusTimestamp: "1765365600.000000000",
      }),
    });
    expect(check.baconBadge).toBe(false);
  });

  it("ignores sales from another seller (seller binding)", async () => {
    const { x402PurchasesForBuyer, walletTopicForms } = await import("./badges");
    const topics = await walletTopicForms(BUYER);
    const check = await x402PurchasesForBuyer(topics, {
      listSales: async () => [
        {
          txId: SALE_TX,
          sellerUsername: "someone-else",
          sellerAccount: "0.0.99999999",
          serviceSlug: null,
          listingId: "bacon-badge",
          amountTinybars: AMOUNT,
          asset: "HBAR",
          buyerAccount: null,
          recordedAtMs: Date.now(),
          forwardStatus: "unknown",
          forwardTx: null,
          forwardedAmountTinybars: null,
          forwardCheckedAtMs: 0,
          refundPromise: null,
        },
      ],
      verifyPayment: async () => ({
        ok: true as const,
        payer: BUYER,
        amountTinybars: AMOUNT,
        consensusTimestamp: "1765365600.000000000",
      }),
    });
    expect(check.baconBadge).toBe(false);
  });
});

describe("verifyPurchaseDetailed x402 fallthrough", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/results/logs")) {
          return { ok: true, json: async () => ({ logs: [] }) } as Response;
        }
        if (String(url).includes("/api/v1/accounts/0.0.10860063")) {
          return { ok: true, json: async () => ({ evm_address: BACON_ALIAS }) } as Response;
        }
        return { ok: true, json: async () => ({}) } as Response;
      }),
    );
  }

  it("verifies an x402 buyer when the log scan finds nothing", async () => {
    const { verifyPurchaseDetailed } = await import("./badges");
    // Seed the seller's x402 sale record (default store — the same
    // singleton the gate reads).
    await recordX402Sale({
      txId: SALE_TX,
      sellerUsername: "bacon-the-dino",
      sellerAccount: SELLER,
      serviceSlug: null,
      listingId: "bacon-badge",
      amountTinybars: AMOUNT,
    });
    stubFetch();
    const d = await verifyPurchaseDetailed(BUYER, "bacon-badge", BACON_ALIAS, {
      sellerUsername: "bacon-the-dino",
      verifyPayment: async () => ({
        ok: true as const,
        payer: BUYER,
        amountTinybars: AMOUNT,
        consensusTimestamp: "1765365600.000000000",
      }),
    });
    expect(d.verified).toBe(true);
    expect(d.sellerMatches).toBe(true);
    expect(d.tx).toBe(SALE_TX);
    expect(d.reason).toMatch(/x402/);
    expect(d.reason).not.toMatch(/98\/2 atomically/);
    vi.unstubAllGlobals();
  });

  it("still refuses when the x402 payment does not verify", async () => {
    const { verifyPurchaseDetailed } = await import("./badges");
    await recordX402Sale({
      txId: SALE_TX,
      sellerUsername: "bacon-the-dino",
      sellerAccount: SELLER,
      serviceSlug: null,
      listingId: "bacon-badge",
      amountTinybars: AMOUNT,
    });
    stubFetch();
    const d = await verifyPurchaseDetailed(BUYER, "bacon-badge", BACON_ALIAS, {
      sellerUsername: "bacon-the-dino",
      verifyPayment: async () => ({ ok: false as const, reason: "not found", retryable: true }),
    });
    expect(d.verified).toBe(false);
    vi.unstubAllGlobals();
  });
});
