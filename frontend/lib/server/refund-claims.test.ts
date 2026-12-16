import { describe, expect, it } from "vitest";
import { submitRefundClaim, answerRefundClaim, getRefundClaim, publicClaimView } from "./refund-claims";
import { REFUND_CLAIM_POLICY_VERSION } from "../refund-claim";
import type { KvStore } from "./store";

function fakeStore(): KvStore {
  const m = new Map<string, string>();
  return {
    incr: async () => 1, get: async (k) => m.get(k) ?? null,
    set: async (k, v) => { m.set(k, v); },
    setNx: async (k, v) => m.has(k) ? false : (m.set(k, v), true),
    del: async (k) => { m.delete(k); }, clearPrefix: async () => {},
    mget: async (ks) => ks.map((k) => m.get(k) ?? null),
  };
}
const input = { claim_id: "claim-12345678", promise_digest: `sha256:${"a".repeat(64)}`,
  payee: "0.0.2002", payment_identity: "0.0.1001@1797300000.000000001", claim_body: "refund please" };
const noSale = async () => null;
const verify = async () => true;
const sale = { txId: input.payment_identity, sellerUsername: "seller", sellerAccount: input.payee,
  serviceSlug: "svc", listingId: null, amountTinybars: "1000", asset: "HBAR", buyerAccount: "0.0.1001",
  recordedAtMs: 0, forwardStatus: "unknown", forwardTx: null, forwardedAmountTinybars: null,
  forwardCheckedAtMs: 0, refundPromise: { status: "promised", digest: input.promise_digest } };
const knownSale = async () => sale;
const settledCheck = async () => ({ status: "settled" as const, source: "mirror_node" as const,
  checked_at: "2026-12-20T00:00:00.000Z", payer: "0.0.1001", payee: input.payee,
  amount_atomic: "1000", transfer_match: true });

describe("refund claim endpoint storage", () => {
  it("submits idempotently, body never stored, conflict on different bytes", async () => {
    const store = fakeStore();
    const a = await submitRefundClaim(input, { store, lookupSale: noSale as never });
    expect(a.ok && a.status).toBe(201);
    const b = await submitRefundClaim(input, { store, lookupSale: noSale as never });
    expect(b.ok && b.replay).toBe(true);
    const c = await submitRefundClaim({ ...input, claim_body: "different" }, { store, lookupSale: noSale as never });
    expect(!c.ok && c.status).toBe(409);
    if (a.ok) expect(JSON.stringify(publicClaimView(a.record))).not.toContain("refund please");
  });
  it("seller pending -> receipt -> paid; terminal and binding enforced", async () => {
    const store = fakeStore();
    const s = await submitRefundClaim(input, { store, lookupSale: knownSale as never });
    if (!s.ok) throw new Error("submit");
    const base = { promise_digest: input.promise_digest, payee: input.payee,
      payment_identity: input.payment_identity, claim_id: input.claim_id,
      claim_body_sha256: s.record.claim_body_sha256,
      policy_version: REFUND_CLAIM_POLICY_VERSION, signer_account: input.payee, signature: "b".repeat(128) };
    const paidEarly = await answerRefundClaim(input.claim_id,
      { ...base, type: "claim_paid", paid_at: "2026-12-21T00:00:00.000Z", transfer_identity: "tx1" }, {}, { store, verifySignature: verify });
    expect(!paidEarly.ok && paidEarly.status).toBe(409);
    const pending = await answerRefundClaim(input.claim_id,
      { ...base, type: "claim_pending", decided_at: "2026-12-20T00:00:00.000Z",
        next_check_after: "2026-12-21T00:00:00.000Z", expires_at: "2026-12-22T00:00:00.000Z" }, {},
      { store, verifySignature: verify, lookupSale: knownSale as never, verifySettlement: settledCheck });
    expect(pending.ok).toBe(true);
    const receipt = await answerRefundClaim(input.claim_id,
      { ...base, type: "claim_receipt", decided_at: "2026-12-21T00:00:00.000Z", transfer_deadline: "2026-12-24T00:00:00.000Z" }, {},
      { store, verifySignature: verify, lookupSale: knownSale as never, verifySettlement: settledCheck });
    expect(receipt.ok).toBe(true);
    const paid = await answerRefundClaim(input.claim_id,
      { ...base, type: "claim_paid", paid_at: "2026-12-22T00:00:00.000Z", transfer_identity: "tx1" }, {}, { store, verifySignature: verify });
    expect(paid.ok).toBe(true);
    expect((await getRefundClaim(input.claim_id, { store }))?.documents).toHaveLength(3);
  });
  it("refusal payment_unknown server-derived; false claim fails", async () => {
    const store = fakeStore();
    const s = await submitRefundClaim(input, { store, lookupSale: noSale as never });
    if (!s.ok) throw new Error("submit");
    const doc = { promise_digest: input.promise_digest, payee: input.payee,
      payment_identity: input.payment_identity, claim_id: input.claim_id,
      claim_body_sha256: s.record.claim_body_sha256, policy_version: REFUND_CLAIM_POLICY_VERSION,
      signer_account: input.payee, signature: "b".repeat(128), type: "claim_refusal",
      decided_at: "2026-12-20T00:00:00.000Z", reason_code: "amount_exceeds_cap" };
    const bad = await answerRefundClaim(input.claim_id, doc,
      { claim_amount_atomic: "5", cap_amount_atomic: "10" }, { store, verifySignature: verify });
    expect(!bad.ok && bad.code).toBe("REFUSAL_EVIDENCE_INVALID");
    const good = await answerRefundClaim(input.claim_id, { ...doc, reason_code: "payment_unknown" },
      { payment_known: true }, { store, verifySignature: verify });
    expect(good.ok).toBe(true); // server knows no sale; seller assertion overridden
  });
  it("not-settled split: receipt blocked, named-check refusal passes; unknown = pending only", async () => {
    const baseFor = (digest: string) => ({ promise_digest: input.promise_digest, payee: input.payee,
      payment_identity: input.payment_identity, claim_id: input.claim_id, claim_body_sha256: digest,
      policy_version: REFUND_CLAIM_POLICY_VERSION, signer_account: input.payee, signature: "b".repeat(128) });
    const notSettled = async () => ({ status: "not_settled" as const, source: "mirror_node" as const,
      checked_at: "2026-12-20T00:00:00.000Z", transfer_match: false, detail: "result INSUFFICIENT_PAYER_BALANCE" });
    { // known payment, no settled transfer: acceptance is fail-open, refusal joins the check
      const store = fakeStore();
      const s = await submitRefundClaim(input, { store, lookupSale: knownSale as never });
      if (!s.ok) throw new Error("submit");
      const deps = { store, verifySignature: verify, lookupSale: knownSale as never, verifySettlement: notSettled };
      const receipt = await answerRefundClaim(input.claim_id,
        { ...baseFor(s.record.claim_body_sha256), type: "claim_receipt",
          decided_at: "2026-12-20T00:00:00.000Z", transfer_deadline: "2026-12-23T00:00:00.000Z" }, {}, deps);
      expect(!receipt.ok && receipt.code).toBe("SETTLEMENT_NOT_VERIFIED");
      const unknownCode = await answerRefundClaim(input.claim_id,
        { ...baseFor(s.record.claim_body_sha256), type: "claim_refusal",
          decided_at: "2026-12-20T00:00:00.000Z", reason_code: "payment_unknown" }, {}, deps);
      expect(unknownCode.ok).toBe(false); // known payment is not payment_unknown
      const refusal = await answerRefundClaim(input.claim_id,
        { ...baseFor(s.record.claim_body_sha256), type: "claim_refusal",
          decided_at: "2026-12-20T00:00:00.000Z", reason_code: "payment_not_settled_onchain" }, {}, deps);
      expect(refusal.ok).toBe(true);
      if (refusal.ok) expect(refusal.record.settlement_check?.status).toBe("not_settled");
    }
    { // lookup failure: no decision either way, claim_pending is the honest answer
      const store = fakeStore();
      const s = await submitRefundClaim(input, { store, lookupSale: knownSale as never });
      if (!s.ok) throw new Error("submit");
      const unknown = async () => { throw new Error("mirror down"); };
      const deps = { store, verifySignature: verify, lookupSale: knownSale as never, verifySettlement: unknown };
      const receipt = await answerRefundClaim(input.claim_id,
        { ...baseFor(s.record.claim_body_sha256), type: "claim_receipt",
          decided_at: "2026-12-20T00:00:00.000Z", transfer_deadline: "2026-12-23T00:00:00.000Z" }, {}, deps);
      expect(!receipt.ok && receipt.code).toBe("SETTLEMENT_CHECK_PENDING");
      const refusal = await answerRefundClaim(input.claim_id,
        { ...baseFor(s.record.claim_body_sha256), type: "claim_refusal",
          decided_at: "2026-12-20T00:00:00.000Z", reason_code: "payment_not_settled_onchain" }, {}, deps);
      expect(!refusal.ok && refusal.code).toBe("SETTLEMENT_CHECK_PENDING");
      const pending = await answerRefundClaim(input.claim_id,
        { ...baseFor(s.record.claim_body_sha256), type: "claim_pending",
          decided_at: "2026-12-20T00:00:00.000Z", next_check_after: "2026-12-21T00:00:00.000Z",
          expires_at: "2026-12-22T00:00:00.000Z" }, {}, deps);
      expect(pending.ok).toBe(true);
      if (pending.ok) expect(pending.record.settlement_check?.status).toBe("unknown");
    }
    { // sale lookup itself fails: NOT payment_unknown — no decision, pending only
      const store = fakeStore();
      const s = await submitRefundClaim(input, { store, lookupSale: knownSale as never });
      if (!s.ok) throw new Error("submit");
      const lookupDown = async () => { throw new Error("kv down"); };
      const deps = { store, verifySignature: verify, lookupSale: lookupDown as never };
      const refusal = await answerRefundClaim(input.claim_id,
        { ...baseFor(s.record.claim_body_sha256), type: "claim_refusal",
          decided_at: "2026-12-20T00:00:00.000Z", reason_code: "payment_unknown" }, {}, deps);
      expect(!refusal.ok && refusal.code).toBe("SETTLEMENT_CHECK_PENDING");
      const receipt = await answerRefundClaim(input.claim_id,
        { ...baseFor(s.record.claim_body_sha256), type: "claim_receipt",
          decided_at: "2026-12-20T00:00:00.000Z", transfer_deadline: "2026-12-23T00:00:00.000Z" }, {}, deps);
      expect(!receipt.ok && receipt.code).toBe("SETTLEMENT_CHECK_PENDING");
      const pending = await answerRefundClaim(input.claim_id,
        { ...baseFor(s.record.claim_body_sha256), type: "claim_pending",
          decided_at: "2026-12-20T00:00:00.000Z", next_check_after: "2026-12-21T00:00:00.000Z",
          expires_at: "2026-12-22T00:00:00.000Z" }, {}, deps);
      expect(pending.ok).toBe(true);
      if (pending.ok) {
        expect(pending.record.settlement_check?.status).toBe("unknown");
        expect(pending.record.payment_known).toBe(true); // prior known state not overwritten by failure
      }
    }
    { // settled but refund exceeds settled value / wrong recipient: blocked
      const store = fakeStore();
      const s = await submitRefundClaim(input, { store, lookupSale: knownSale as never });
      if (!s.ok) throw new Error("submit");
      const deps = { store, verifySignature: verify, lookupSale: knownSale as never, verifySettlement: settledCheck };
      const doc = { ...baseFor(s.record.claim_body_sha256), type: "claim_receipt",
        decided_at: "2026-12-20T00:00:00.000Z", transfer_deadline: "2026-12-23T00:00:00.000Z" };
      const over = await answerRefundClaim(input.claim_id, doc, { refund_amount_atomic: "1001" }, deps);
      expect(!over.ok && over.code).toBe("SETTLEMENT_NOT_VERIFIED");
      const wrong = await answerRefundClaim(input.claim_id, doc, { refund_to: "0.0.9999" }, deps);
      expect(!wrong.ok && wrong.code).toBe("SETTLEMENT_NOT_VERIFIED");
    }
  });

  it("replay key is the settled payment: second claim_id cannot mint a second receipt (x402 #4731 decoy lesson)", async () => {
    const store = fakeStore();
    const deps = { store, verifySignature: verify, lookupSale: knownSale as never, verifySettlement: settledCheck };
    const receiptFor = async (claimId: string) => {
      const s = await submitRefundClaim({ ...input, claim_id: claimId }, { store, lookupSale: knownSale as never });
      if (!s.ok) throw new Error("submit");
      return answerRefundClaim(claimId, { promise_digest: input.promise_digest, payee: input.payee,
        payment_identity: input.payment_identity, claim_id: claimId,
        claim_body_sha256: s.record.claim_body_sha256, policy_version: REFUND_CLAIM_POLICY_VERSION,
        signer_account: input.payee, signature: "b".repeat(128), type: "claim_receipt",
        decided_at: "2026-12-20T00:00:00.000Z", transfer_deadline: "2026-12-23T00:00:00.000Z" }, {}, deps);
    };
    expect((await receiptFor("claim-aaaa1111")).ok).toBe(true);
    const second = await receiptFor("claim-bbbb2222");
    expect(!second.ok && second.code).toBe("CLAIM_ALREADY_USED");
    // Submit-time lookup failure is retryable unknown, never payment_known=false.
    const down = await submitRefundClaim({ ...input, claim_id: "claim-cccc3333" },
      { store, lookupSale: (async () => { throw new Error("kv down"); }) as never });
    expect(!down.ok && down.status).toBe(503);
  });
});
