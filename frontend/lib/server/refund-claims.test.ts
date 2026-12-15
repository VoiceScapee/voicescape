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
    const s = await submitRefundClaim(input, { store, lookupSale: noSale as never });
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
        next_check_after: "2026-12-21T00:00:00.000Z", expires_at: "2026-12-22T00:00:00.000Z" }, {}, { store, verifySignature: verify });
    expect(pending.ok).toBe(true);
    const receipt = await answerRefundClaim(input.claim_id,
      { ...base, type: "claim_receipt", decided_at: "2026-12-21T00:00:00.000Z", transfer_deadline: "2026-12-24T00:00:00.000Z" }, {}, { store, verifySignature: verify });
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
});
