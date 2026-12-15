/**
 * Refund claim documents (x402 #4731 refused-claim gap).
 * Pins: three signed answers + claim_paid, byte binding (tamper
 * changes the sign message), closed reason vocabulary, signer=payee
 * anchor, silence semantics (pending expiry = missed obligation,
 * no-response = unprovable with no reason_code), refusal evidence
 * checks, and single-use replay decisions.
 */
import { describe, expect, it } from "vitest";
import {
  assessClaimSilence,
  buildClaimSignMessage,
  checkClaimReceiptSettlement,
  checkRefusalEvidence,
  claimBodyDigest,
  decideClaimReplay,
  parseClaimDocument,
  verifyClaimDocument,
  NO_RESPONSE_UNPROVABLE,
  REFUND_CLAIM_POLICY_VERSION,
  type ClaimDocument,
  type ClaimReceipt,
  type ClaimRefusal,
} from "./refund-claim";

const BINDING = {
  promise_digest: `sha256:${"a".repeat(64)}`,
  payee: "0.0.2002",
  payment_identity: "0.0.1001@1797300000.000000001",
  claim_id: "claim-1",
  claim_body_sha256: `sha256:${"c".repeat(64)}`,
  policy_version: REFUND_CLAIM_POLICY_VERSION,
  signer_account: "0.0.2002",
  signature: "b".repeat(128),
} as const;
const RECEIPT: ClaimReceipt = {
  ...BINDING, type: "claim_receipt",
  decided_at: "2026-12-20T12:00:00.000Z", transfer_deadline: "2026-12-23T12:00:00.000Z",
};
const REFUSAL: ClaimRefusal = {
  ...BINDING, type: "claim_refusal",
  decided_at: "2026-12-20T12:00:00.000Z", reason_code: "claim_after_window",
};
const PENDING: ClaimDocument = {
  ...BINDING, type: "claim_pending", decided_at: "2026-12-20T12:00:00.000Z",
  next_check_after: "2026-12-21T12:00:00.000Z", expires_at: "2026-12-22T12:00:00.000Z",
};
const PAID: ClaimDocument = {
  ...BINDING, type: "claim_paid",
  paid_at: "2026-12-21T12:00:00.000Z", transfer_identity: "0.0.2002@1797400000.000000002",
};

describe("parseClaimDocument", () => {
  it("accepts all four signed document types", () => {
    for (const doc of [RECEIPT, REFUSAL, PENDING, PAID]) {
      expect(parseClaimDocument(doc)?.type).toBe(doc.type);
    }
  });
  it("rejects free-form reason codes — a signature over 'no' proves nothing", () => {
    expect(parseClaimDocument({ ...REFUSAL, reason_code: "seller_declined" })).toBeNull();
    expect(parseClaimDocument({ ...REFUSAL, reason_code: "invalid_claim" })).toBeNull();
    expect(parseClaimDocument({ ...REFUSAL, reason_code: "never_answered" })).toBeNull();
  });
  it("rejects a signer who is not the payee (same key anchor as the promise)", () => {
    expect(parseClaimDocument({ ...REFUSAL, signer_account: "0.0.9999" })).toBeNull();
  });
  it("rejects incoherent times and malformed binding", () => {
    expect(parseClaimDocument({ ...RECEIPT, transfer_deadline: RECEIPT.decided_at })).toBeNull();
    expect(parseClaimDocument({ ...PENDING, expires_at: "2026-12-21T12:00:00.000Z" })).toBeNull();
    expect(parseClaimDocument({ ...REFUSAL, claim_body_sha256: "sha256:xyz" })).toBeNull();
    expect(parseClaimDocument({ ...REFUSAL, policy_version: "refund-claim-v0" })).toBeNull();
    expect(parseClaimDocument({ ...PAID, transfer_identity: "" })).toBeNull();
  });
});

describe("byte binding", () => {
  it("every bound field changes the sign message; types are domain-separated", () => {
    const base = buildClaimSignMessage(REFUSAL);
    expect(buildClaimSignMessage({ ...REFUSAL, promise_digest: `sha256:${"d".repeat(64)}` })).not.toBe(base);
    expect(buildClaimSignMessage({ ...REFUSAL, claim_body_sha256: `sha256:${"e".repeat(64)}` })).not.toBe(base);
    expect(buildClaimSignMessage({ ...REFUSAL, payment_identity: "0.0.1001@1.1" })).not.toBe(base);
    expect(buildClaimSignMessage({ ...REFUSAL, reason_code: "amount_exceeds_cap" })).not.toBe(base);
    expect(buildClaimSignMessage(RECEIPT)).not.toContain("refusal");
    expect(buildClaimSignMessage(PAID)).toContain(PAID.transfer_identity);
  });
  it("claim body digest is sha256 of exact bytes", async () => {
    expect(await claimBodyDigest("refund please")).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(await claimBodyDigest("refund please")).not.toBe(await claimBodyDigest("refund please "));
  });
  it("verify requires the injected signature check to pass", async () => {
    expect(await verifyClaimDocument(REFUSAL, async () => true)).toEqual(REFUSAL);
    expect(await verifyClaimDocument(REFUSAL, async () => false)).toBeNull();
    expect(await verifyClaimDocument(REFUSAL, async () => { throw new Error("mirror down"); })).toBeNull();
  });
});

describe("silence semantics", () => {
  const after = Date.parse("2026-12-25T12:00:00.000Z");
  it("silence past a signed pending expiry is a checkable missed obligation", () => {
    expect(assessClaimSilence(PENDING, after).status).toBe("missed-obligation");
    expect(assessClaimSilence(PENDING, Date.parse("2026-12-21T13:00:00.000Z")).status).toBe("awaiting");
  });
  it("accepted but unpaid past its signed deadline is a missed obligation", () => {
    expect(assessClaimSilence(RECEIPT, after).status).toBe("missed-obligation");
    expect(assessClaimSilence(PAID, after).status).toBe("awaiting");
  });
  it("no response at all is explicitly unprovable, with no reason_code", () => {
    const a = assessClaimSilence(null, after);
    expect(a).toEqual(NO_RESPONSE_UNPROVABLE);
    expect(a.provable).toBe(false);
    expect("reason_code" in a).toBe(false);
  });
});

describe("checkRefusalEvidence", () => {
  it("each closed code must join its evidence", () => {
    expect(checkRefusalEvidence(REFUSAL, { window_end: "2026-12-19T12:00:00.000Z" })).toBe(true);
    expect(checkRefusalEvidence(REFUSAL, { window_end: "2026-12-21T12:00:00.000Z" })).toBe(false);
    expect(checkRefusalEvidence(REFUSAL, {})).toBe(false);
    const path: ClaimRefusal = { ...REFUSAL, reason_code: "path_out_of_scope" };
    expect(checkRefusalEvidence(path, { request_path: "/api/xy", scope_paths: ["/api/x"] })).toBe(true);
    expect(checkRefusalEvidence(path, { request_path: "/api/x/y", scope_paths: ["/api/x"] })).toBe(false);
    const unknown: ClaimRefusal = { ...REFUSAL, reason_code: "payment_unknown" };
    expect(checkRefusalEvidence(unknown, { payment_known: false })).toBe(true);
    expect(checkRefusalEvidence(unknown, { payment_known: true })).toBe(false);
    // payment_not_settled_onchain is distinct from payment_unknown:
    // known payment + named check ran + no settled transfer.
    const notSettled: ClaimRefusal = { ...REFUSAL, reason_code: "payment_not_settled_onchain" };
    const check = { source: "mirror_node" as const, checked_at: "2026-12-20T12:00:00.000Z" };
    expect(checkRefusalEvidence(notSettled, { payment_known: true,
      settlement_check: { ...check, status: "not_settled", transfer_match: false } })).toBe(true);
    expect(checkRefusalEvidence(notSettled, { payment_known: false,
      settlement_check: { ...check, status: "not_settled", transfer_match: false } })).toBe(false);
    // Lookup failure (unknown) can never ground the refusal.
    expect(checkRefusalEvidence(notSettled, { payment_known: true,
      settlement_check: { ...check, status: "unknown", transfer_match: false } })).toBe(false);
    expect(checkRefusalEvidence(notSettled, { payment_known: true })).toBe(false);
    const used: ClaimRefusal = { ...REFUSAL, reason_code: "claim_already_used" };
    expect(checkRefusalEvidence(used, { prior_claim_receipt_id: "claim-0" })).toBe(true);
    expect(checkRefusalEvidence(used, {})).toBe(false);
    const cap: ClaimRefusal = { ...REFUSAL, reason_code: "amount_exceeds_cap" };
    // BigInt atomic compare: 2^53+1 must not round through a double.
    expect(checkRefusalEvidence(cap, { claim_amount_atomic: "9007199254740993", cap_amount_atomic: "9007199254740992" })).toBe(true);
    expect(checkRefusalEvidence(cap, { claim_amount_atomic: "100", cap_amount_atomic: "100" })).toBe(false);
  });
});

describe("checkClaimReceiptSettlement", () => {
  const settled = { status: "settled" as const, source: "mirror_node" as const,
    checked_at: "2026-12-20T12:00:00.000Z", payer: "0.0.1001", payee: "0.0.2002",
    amount_atomic: "1000", transfer_match: true };
  it("acceptance requires settled transfer; refund <= settled, payer only", () => {
    expect(checkClaimReceiptSettlement(RECEIPT, { settlement_check: settled })).toBe(true);
    expect(checkClaimReceiptSettlement(RECEIPT,
      { settlement_check: settled, refund_amount_atomic: "1000", refund_to: "0.0.1001" })).toBe(true);
    expect(checkClaimReceiptSettlement(RECEIPT,
      { settlement_check: settled, refund_amount_atomic: "1001" })).toBe(false);
    expect(checkClaimReceiptSettlement(RECEIPT,
      { settlement_check: settled, refund_to: "0.0.9999" })).toBe(false);
    expect(checkClaimReceiptSettlement(RECEIPT,
      { settlement_check: { ...settled, payee: "0.0.9999" } })).toBe(false);
  });
  it("unknown / not-settled / missing evidence never grounds acceptance", () => {
    expect(checkClaimReceiptSettlement(RECEIPT, {})).toBe(false);
    expect(checkClaimReceiptSettlement(RECEIPT,
      { settlement_check: { ...settled, status: "unknown", transfer_match: false } })).toBe(false);
    expect(checkClaimReceiptSettlement(RECEIPT,
      { settlement_check: { ...settled, status: "not_settled", transfer_match: false } })).toBe(false);
  });
});

describe("decideClaimReplay", () => {
  it("same claim + same body replays idempotently; different claim is already-used", () => {
    expect(decideClaimReplay(null, REFUSAL)).toBe("new");
    expect(decideClaimReplay(REFUSAL, REFUSAL)).toBe("idempotent-replay");
    expect(decideClaimReplay(REFUSAL, { claim_id: "claim-2", claim_body_sha256: REFUSAL.claim_body_sha256 })).toBe("claim_already_used");
    expect(decideClaimReplay(REFUSAL, { claim_id: "claim-1", claim_body_sha256: `sha256:${"f".repeat(64)}` })).toBe("claim_already_used");
  });
});
