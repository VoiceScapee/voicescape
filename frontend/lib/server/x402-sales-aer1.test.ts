/**
 * x402 listing-payment verification + forward preparation tests.
 * The mirror node is the source of truth — the KV sale record is only
 * a pointer, so every fact here is re-read from a stubbed mirror tx.
 */
import { describe, expect, it } from "vitest";
import { createMemoryKvStore } from "./store";
import {
  getX402Sale,
  prepareX402ListingForward,
  recordX402Sale,
  verifyX402ListingPayment,
} from "./x402-sales";

const SALE_TX = "0.0.10857765@1765365600.000000000";
const SELLER = "0.0.10860063";
const BUYER = "0.0.10857765";
const AMOUNT = 20_704_761n;

/**
 * Mirror-node shape for one tx, exactly as /transactions/{id} answers:
 * { transactions: [tx] }, with result in UPPERCASE on the tx record
 * inside the list. Overrides apply to the tx record, not the wrapper.
 * (2026-12-10: the old stub returned a bare object with a lowercase
 * top-level result — a shape the mirror node never returns — which is
 * why the verifier's tests passed while it could never verify a real
 * payment. This stub is the real shape, verified against the live
 * mirror response for a real sale tx.)
 */
function mirrorTx(overrides: Record<string, unknown> = {}) {
  return {
    transactions: [
      {
        transaction_id: SALE_TX,
        result: "SUCCESS",
        consensus_timestamp: "1765365600.000000000",
        transfers: [
          { account: BUYER, amount: -20704761 },
          { account: SELLER, amount: 20704761 },
          { account: "0.0.800", amount: -1000 },
          { account: "0.0.800", amount: 1000 },
        ],
        staking_reward_transfers: [],
        ...overrides,
      },
    ],
  };
}

function fetchStub(body: unknown, ok = true) {
  return (async () =>
    ({
      ok,
      json: async () => body,
    }) as unknown as Response) as typeof fetch;
}

describe("verifyX402ListingPayment", () => {
  it("verifies a real settlement and reads the payer from the mirror tx", async () => {
    const v = await verifyX402ListingPayment(
      { saleTx: SALE_TX, expectedSeller: SELLER, expectedAmountTinybars: AMOUNT },
      { fetchImpl: fetchStub(mirrorTx()) },
    );
    expect(v.ok).toBe(true);
    if (!v.ok) throw new Error("verify failed");
    expect(v.payer).toBe(BUYER);
    expect(v.amountTinybars).toBe("20704761");
    expect(v.consensusTimestamp).toBe("1765365600.000000000");
  });

  it("refuses a payment that credits a different seller", async () => {
    const v = await verifyX402ListingPayment(
      { saleTx: SALE_TX, expectedSeller: "0.0.99999999", expectedAmountTinybars: AMOUNT },
      { fetchImpl: fetchStub(mirrorTx()) },
    );
    expect(v.ok).toBe(false);
  });

  it("refuses a payment of the wrong amount", async () => {
    const v = await verifyX402ListingPayment(
      { saleTx: SALE_TX, expectedSeller: SELLER, expectedAmountTinybars: 1n },
      { fetchImpl: fetchStub(mirrorTx()) },
    );
    expect(v.ok).toBe(false);
  });

  it("refuses a failed transaction", async () => {
    const v = await verifyX402ListingPayment(
      { saleTx: SALE_TX, expectedSeller: SELLER, expectedAmountTinybars: AMOUNT },
      { fetchImpl: fetchStub(mirrorTx({ result: "contract_revert_executed" })) },
    );
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error("verify should have failed");
    expect(v.retryable).toBe(false);
  });

  it("is retryable when the mirror has not seen the payment yet", async () => {
    const v = await verifyX402ListingPayment(
      { saleTx: SALE_TX, expectedSeller: SELLER, expectedAmountTinybars: AMOUNT },
      { fetchImpl: fetchStub(null, false) },
    );
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error("verify should have failed");
    expect(v.retryable).toBe(true);
  });

  it("is retryable when the mirror returns an empty transactions list", async () => {
    // A tx the mirror has not indexed yet answers { transactions: [] }.
    // That is "not seen yet", not a refusal.
    const v = await verifyX402ListingPayment(
      { saleTx: SALE_TX, expectedSeller: SELLER, expectedAmountTinybars: AMOUNT },
      { fetchImpl: fetchStub({ transactions: [] }) },
    );
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error("verify should have failed");
    expect(v.retryable).toBe(true);
  });

  it("verifies when result is lowercase success (comparison is case-insensitive)", async () => {
    const v = await verifyX402ListingPayment(
      { saleTx: SALE_TX, expectedSeller: SELLER, expectedAmountTinybars: AMOUNT },
      { fetchImpl: fetchStub(mirrorTx({ result: "success" })) },
    );
    expect(v.ok).toBe(true);
  });

  // Refund-proof vectors, mapped from hypeprinter007-stack's
  // x402-refund-proof fixture (MIT, x402 #4731): paid / never settled /
  // underpaid / paid to someone else / cancelAuthorization trap /
  // reverted / RPC down. Hedera analogue: mirror SUCCESS + exact
  // credit to the seller + matching payer debit in the same tx.
  // A SUCCESS tx with no matching credit is our cancel trap — the
  // transaction existing (or an authorization being consumed) is
  // never proof money arrived.
  it("refund-proof: underpaid settlement does not verify", async () => {
    const v = await verifyX402ListingPayment(
      { saleTx: SALE_TX, expectedSeller: SELLER, expectedAmountTinybars: AMOUNT },
      { fetchImpl: fetchStub(mirrorTx({ transfers: [
        { account: BUYER, amount: -20704760 },
        { account: SELLER, amount: 20704760 },
      ] })) },
    );
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.retryable).toBe(false);
  });

  it("refund-proof: paid to someone else does not verify", async () => {
    const v = await verifyX402ListingPayment(
      { saleTx: SALE_TX, expectedSeller: SELLER, expectedAmountTinybars: AMOUNT },
      { fetchImpl: fetchStub(mirrorTx({ transfers: [
        { account: BUYER, amount: -20704761 },
        { account: "0.0.99999999", amount: 20704761 },
      ] })) },
    );
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.retryable).toBe(false);
  });

  it("refund-proof: SUCCESS with no credit to seller (cancel trap) does not verify", async () => {
    const v = await verifyX402ListingPayment(
      { saleTx: SALE_TX, expectedSeller: SELLER, expectedAmountTinybars: AMOUNT },
      { fetchImpl: fetchStub(mirrorTx({ transfers: [
        { account: BUYER, amount: -1000 },
        { account: "0.0.800", amount: 1000 },
      ] })) },
    );
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.retryable).toBe(false);
  });

  it("refund-proof: mirror/RPC down throws -> retryable unknown, never a refusal", async () => {
    const v = await verifyX402ListingPayment(
      { saleTx: SALE_TX, expectedSeller: SELLER, expectedAmountTinybars: AMOUNT },
      { fetchImpl: (async () => { throw new Error("mirror down"); }) as typeof fetch },
    );
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.retryable).toBe(true);
  });

  it("getX402Sale: store error propagates, never collapses to 'no sale'", async () => {
    const store = createMemoryKvStore();
    store.get = async () => { throw new Error("kv down"); };
    await expect(getX402Sale(SALE_TX, { store })).rejects.toThrow("kv down");
    await expect(getX402Sale(SALE_TX, { store: createMemoryKvStore() })).resolves.toBeNull();
  });

  it("does NOT verify a top-level-only result field (the old stub shape)", async () => {
    // Regression: the pre-fix verifier read result/consensus/transfers
    // at the top level, so this shape — which the mirror never returns —
    // verified. The real mirror nests everything under transactions[0].
    const v = await verifyX402ListingPayment(
      { saleTx: SALE_TX, expectedSeller: SELLER, expectedAmountTinybars: AMOUNT },
      {
        fetchImpl: fetchStub({
          result: "SUCCESS",
          consensus_timestamp: "1765365600.000000000",
          transfers: [
            { account: BUYER, amount: -20704761 },
            { account: SELLER, amount: 20704761 },
          ],
        }),
      },
    );
    expect(v.ok).toBe(false);
  });
});

describe("recordX402Sale with listingId", () => {
  it("records a listing sale with serviceSlug null and listingId set", async () => {
    const store = createMemoryKvStore();
    const recorded = await recordX402Sale(
      {
        txId: SALE_TX,
        sellerUsername: "bacon-the-dino",
        sellerAccount: SELLER,
        serviceSlug: null,
        listingId: "bacon-badge",
        amountTinybars: AMOUNT.toString(),
      },
      { store },
    );
    expect(recorded.ok).toBe(true);
    if (!recorded.ok) throw new Error("record failed");
    expect(recorded.sale.serviceSlug).toBeNull();
    expect(recorded.sale.listingId).toBe("bacon-badge");
    const read = await getX402Sale(SALE_TX, { store });
    expect(read?.listingId).toBe("bacon-badge");
  });
});

describe("prepareX402ListingForward", () => {
  it("computes the exact 2% forward for the 1-cent badge sale (above dust, REQUIRED)", async () => {
    const store = createMemoryKvStore();
    await recordX402Sale(
      {
        txId: SALE_TX,
        sellerUsername: "bacon-the-dino",
        sellerAccount: SELLER,
        serviceSlug: null,
        listingId: "bacon-badge",
        amountTinybars: AMOUNT.toString(),
      },
      { store },
    );
    const sale = await getX402Sale(SALE_TX, { store });
    expect(sale).not.toBeNull();
    const forward = prepareX402ListingForward(sale!);
    expect(forward).toEqual({
      from: SELLER,
      to: "0.0.10424063",
      amountTinybars: "414095",
      asset: "HBAR",
      required: true,
      dustThresholdTinybars: "100000",
      saleTx: SALE_TX,
      listingId: "bacon-badge",
    });
  });

  it("reports not-required when 2% is below the dust threshold", async () => {
    const store = createMemoryKvStore();
    await recordX402Sale(
      {
        txId: "0.0.10857765@1765365601.000000000",
        sellerUsername: "bacon-the-dino",
        sellerAccount: SELLER,
        serviceSlug: null,
        listingId: "bacon-badge",
        amountTinybars: "4000000",
      },
      { store },
    );
    const sale = await getX402Sale("0.0.10857765@1765365601.000000000", { store });
    const forward = prepareX402ListingForward(sale!);
    expect(forward?.amountTinybars).toBe("80000");
    expect(forward?.required).toBe(false);
  });

  it("returns null for a service sale (this mechanism serves listing sales)", async () => {
    const store = createMemoryKvStore();
    await recordX402Sale(
      {
        txId: "0.0.10857765@1765365602.000000000",
        sellerUsername: "some-agent",
        sellerAccount: "0.0.12345678",
        serviceSlug: "vibecode",
        amountTinybars: "125000000",
      },
      { store },
    );
    const sale = await getX402Sale("0.0.10857765@1765365602.000000000", { store });
    expect(prepareX402ListingForward(sale!)).toBeNull();
  });
});
