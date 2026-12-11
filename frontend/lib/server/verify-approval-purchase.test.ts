import { describe, expect, it, vi } from "vitest";
import { PURCHASE_IFACE } from "./contract-events";
import {
  verifyApprovalPurchase,
  type ApprovalPurchaseExpectation,
} from "./verify-approval-purchase";

const EXPECT: ApprovalPurchaseExpectation = {
  ownerAccountId: "0.0.4242",
  contractId: "0.0.10854060",
  sellerEvm: "0x00000000000000000000000000000000000000aa",
  listingId: "listing-1",
  valueTinybar: "100000000",
};
const BUYER = "0x00000000000000000000000000000000000000bb";
const TX = "0.0.4242@1700000000.000000000";

function purchaseLog(over: { seller?: string; listingRef?: string; amount?: bigint } = {}) {
  const frag = PURCHASE_IFACE.getEvent("PurchaseCompleted")!;
  const { topics, data } = PURCHASE_IFACE.encodeEventLog(frag, [
    BUYER,
    over.seller ?? EXPECT.sellerEvm,
    over.listingRef ?? EXPECT.listingId,
    over.amount ?? BigInt(EXPECT.valueTinybar),
    2000000n,
  ]);
  return { topics, data };
}

function mockFetch(opts: {
  tx?: Record<string, unknown> | null;
  logs?: Array<{ topics: string[]; data: string }>;
  status?: string;
  txStatus?: number;
}) {
  return vi.fn(async (url: string) => {
    if (url.includes("/transactions/")) {
      if (opts.txStatus && opts.txStatus !== 200) {
        return new Response("{}", { status: opts.txStatus });
      }
      const tx = opts.tx === undefined
        ? {
            result: "SUCCESS",
            payer_account_id: EXPECT.ownerAccountId,
            entity_id: EXPECT.contractId,
          }
        : opts.tx;
      return Response.json({ transactions: tx ? [tx] : [] });
    }
    return Response.json({
      status: opts.status ?? "0x1",
      contract_id: EXPECT.contractId,
      logs: opts.logs ?? [purchaseLog()],
    });
  }) as unknown as typeof fetch;
}

describe("verifyApprovalPurchase", () => {
  it("accepts a proven purchase matching payer, contract, seller, listing, amount", async () => {
    await expect(verifyApprovalPurchase(TX, EXPECT, mockFetch({}))).resolves.toEqual({ ok: true });
  });

  it("rejects an unverified / unknown tx id (approval must stay pending)", async () => {
    await expect(
      verifyApprovalPurchase(TX, EXPECT, mockFetch({ txStatus: 404 })),
    ).resolves.toEqual({ ok: false, reason: "not-found" });
    await expect(
      verifyApprovalPurchase(TX, EXPECT, mockFetch({ tx: null })),
    ).resolves.toEqual({ ok: false, reason: "not-found" });
  });

  it("rejects a failed transaction", async () => {
    const fetchFn = mockFetch({
      tx: { result: "CONTRACT_REVERT_EXECUTED", payer_account_id: EXPECT.ownerAccountId, entity_id: EXPECT.contractId },
    });
    await expect(verifyApprovalPurchase(TX, EXPECT, fetchFn)).resolves.toEqual({
      ok: false,
      reason: "failed",
    });
  });

  it("rejects someone else's purchase and mismatched listing/amount/seller", async () => {
    const otherPayer = mockFetch({
      tx: { result: "SUCCESS", payer_account_id: "0.0.9999", entity_id: EXPECT.contractId },
    });
    await expect(verifyApprovalPurchase(TX, EXPECT, otherPayer)).resolves.toMatchObject({ ok: false });
    for (const logs of [
      [purchaseLog({ listingRef: "other-listing" })],
      [purchaseLog({ amount: 1n })],
      [purchaseLog({ seller: BUYER })],
      [],
    ]) {
      await expect(verifyApprovalPurchase(TX, EXPECT, mockFetch({ logs }))).resolves.toEqual({
        ok: false,
        reason: "mismatch",
      });
    }
  });

  it("mirror outage is unreachable, never a pass", async () => {
    const down = vi.fn(async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    await expect(verifyApprovalPurchase(TX, EXPECT, down)).resolves.toEqual({
      ok: false,
      reason: "unreachable",
    });
  });
});
