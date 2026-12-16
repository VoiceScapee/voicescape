/**
 * Refund claim endpoint storage + transitions (x402 #4731 follow-through).
 * Buyer submits claim body; server stores only its sha256 + binding
 * (body itself never stored/exposed — may carry PII). Seller answers
 * with a signed document (lib/refund-claim.ts) signed in own wallet;
 * server holds no key, verifies signature via injected mirror check,
 * binding must match submission exactly. Silence semantics preserved:
 * a stored submission is NOT a seller ack — no-response stays
 * unprovable until seller signs claim_pending/receipt.
 */
import { getKvStore, type KvStore } from "./store";
import {
  assessClaimSilence, checkClaimReceiptSettlement, checkRefusalEvidence, claimBodyDigest,
  decideClaimReplay, parseClaimDocument, verifyClaimDocument,
  type ClaimDocument, type ClaimSignatureVerifier, type RefusalEvidence,
  type SettlementCheckEvidence,
} from "../refund-claim";
import { getX402Sale, verifyX402ListingPayment, type X402Sale } from "./x402-sales";

export const REFUND_CLAIM_TTL_MS = 10 * 365 * 24 * 3600_000;
const ACCOUNT_RE = /^0\.0\.\d+$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9._:-]{8,128}$/;

export interface RefundClaimRecord {
  claim_id: string; promise_digest: string; payee: string;
  payment_identity: string; claim_body_sha256: string;
  submitted_at: string; payment_known: boolean;
  /** Last named on-chain settlement check, once an answer needed one. */
  settlement_check?: SettlementCheckEvidence | null;
  documents: ClaimDocument[];
}
export const refundClaimKey = (id: string) => `refund-claim:${id}`;
export const refundClaimsByPayeeKey = (p: string) => `refund-claims:${p}`;
export const refundClaimByPaymentKey = (p: string) => `refund-claim-payment:${p}`;

function parseRecord(raw: string | null): RefundClaimRecord | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as RefundClaimRecord;
    if (!ID_RE.test(v.claim_id ?? "") || !ACCOUNT_RE.test(v.payee ?? "")) return null;
    if (!DIGEST_RE.test(v.promise_digest ?? "") || !DIGEST_RE.test(v.claim_body_sha256 ?? "")) return null;
    const docs = Array.isArray(v.documents) ? v.documents.map(parseClaimDocument).filter(Boolean) as ClaimDocument[] : [];
    const sc = v.settlement_check;
    const settlement_check = sc && (sc.status === "settled" || sc.status === "not_settled" || sc.status === "unknown")
      && (sc.source === "mirror_node" || sc.source === "rpc") && typeof sc.checked_at === "string"
      ? sc : null;
    return { ...v, documents: docs, payment_known: v.payment_known === true, settlement_check };
  } catch { return null; }
}
async function save(store: KvStore, r: RefundClaimRecord) {
  await store.set(refundClaimKey(r.claim_id), JSON.stringify(r), REFUND_CLAIM_TTL_MS);
}
async function indexAdd(store: KvStore, key: string, id: string) {
  const raw = await store.get(key).catch(() => null);
  let ids: string[] = [];
  try { ids = raw ? JSON.parse(raw) : []; } catch { ids = []; }
  if (!ids.includes(id)) { ids.push(id); await store.set(key, JSON.stringify(ids.slice(-500)), REFUND_CLAIM_TTL_MS); }
}

export type ClaimResult =
  | { ok: true; status: number; record: RefundClaimRecord; replay?: boolean }
  | { ok: false; status: number; code: string; error: string };
const fail = (status: number, code: string, error: string): ClaimResult => ({ ok: false, status, code, error });

export async function submitRefundClaim(input: {
  claim_id?: string; promise_digest: string; payee: string;
  payment_identity: string; claim_body: string;
}, deps: { store?: KvStore; nowMs?: number; lookupSale?: typeof getX402Sale } = {}): Promise<ClaimResult> {
  const claim_id = input.claim_id?.trim() || crypto.randomUUID();
  if (!ID_RE.test(claim_id)) return fail(400, "CLAIM_ID_INVALID", "claim_id must be 8-128 safe characters");
  if (!ACCOUNT_RE.test(input.payee ?? "")) return fail(400, "PAYEE_INVALID", "payee must be 0.0.x");
  if (!DIGEST_RE.test(input.promise_digest ?? "")) return fail(400, "PROMISE_DIGEST_INVALID", "promise_digest must be sha256:<hex>");
  if (!input.payment_identity?.trim() || input.payment_identity.length > 256) return fail(400, "PAYMENT_INVALID", "payment_identity required");
  if (!input.claim_body?.trim() || input.claim_body.length > 8192) return fail(400, "CLAIM_BODY_INVALID", "claim_body required, max 8192 chars");
  const store = deps.store ?? getKvStore();
  const digest = await claimBodyDigest(input.claim_body);
  const existing = parseRecord(await store.get(refundClaimKey(claim_id)).catch(() => null));
  if (existing) {
    const same = existing.claim_body_sha256 === digest && existing.payee === input.payee
      && existing.promise_digest === input.promise_digest && existing.payment_identity === input.payment_identity;
    return same ? { ok: true, status: 200, record: existing, replay: true }
      : fail(409, "CLAIM_ID_CONFLICT", "claim_id already used with different bytes");
  }
  // Join recorded sale when present: payee/promise must match receipt pin.
  let sale;
  try {
    sale = await (deps.lookupSale ?? getX402Sale)(input.payment_identity, { store });
  } catch {
    // Lookup failure is not "no such payment" (x402 #4731 decoy lesson:
    // identity must come from what settled, and a check that never ran
    // grounds nothing). Retryable, never a recorded payment_known=false.
    return fail(503, "SETTLEMENT_CHECK_PENDING", "sale lookup failed — retry, not a decision");
  }
  if (sale) {
    if (sale.sellerAccount !== input.payee) return fail(400, "PAYEE_MISMATCH", "payee does not match recorded sale seller");
    const pin = sale.refundPromise;
    if (!pin || pin.status !== "promised") return fail(400, "NO_PROMISE", "recorded sale receipt carries no refund promise");
    if (pin.digest !== input.promise_digest) return fail(400, "PROMISE_DIGEST_MISMATCH", "promise_digest does not match receipt pin");
  }
  const record: RefundClaimRecord = {
    claim_id, promise_digest: input.promise_digest, payee: input.payee,
    payment_identity: input.payment_identity, claim_body_sha256: digest,
    submitted_at: new Date(deps.nowMs ?? Date.now()).toISOString(),
    payment_known: !!sale, documents: [],
  };
  // Atomic claim of id; loser re-reads.
  const won = await store.setNx(refundClaimKey(claim_id), JSON.stringify(record), REFUND_CLAIM_TTL_MS).catch(() => false);
  if (!won) {
    const raced = parseRecord(await store.get(refundClaimKey(claim_id)).catch(() => null));
    if (raced && raced.claim_body_sha256 === digest) return { ok: true, status: 200, record: raced, replay: true };
    return fail(409, "CLAIM_ID_CONFLICT", "claim_id already used");
  }
  await indexAdd(store, refundClaimsByPayeeKey(input.payee), claim_id);
  await indexAdd(store, refundClaimByPaymentKey(input.payment_identity), claim_id);
  return { ok: true, status: 201, record };
}

export async function getRefundClaim(id: string, deps: { store?: KvStore } = {}) {
  if (!ID_RE.test(id)) return null;
  const store = deps.store ?? getKvStore();
  return parseRecord(await store.get(refundClaimKey(id)).catch(() => null));
}
export async function listRefundClaimsForPayee(payee: string, deps: { store?: KvStore } = {}) {
  const store = deps.store ?? getKvStore();
  const raw = await store.get(refundClaimsByPayeeKey(payee)).catch(() => null);
  let ids: string[] = []; try { ids = raw ? JSON.parse(raw) : []; } catch { ids = []; }
  const out: RefundClaimRecord[] = [];
  for (const id of ids.slice(-100)) { const r = await getRefundClaim(id, { store }); if (r) out.push(r); }
  return out;
}

/** Injectable settled-transfer verifier (mirror node in production). */
export type SettlementVerifier = (sale: X402Sale) => Promise<SettlementCheckEvidence>;

/**
 * Derive the settlement check server-side — seller assertion never
 * counts. Known sale + mirror-verified exact transfer to the payee
 * = settled (payer/amount read from chain). Known sale + definitive
 * mirror answer with no matching transfer = not_settled. Lookup
 * failure / mirror lag = unknown: the only honest answer then is
 * claim_pending, never a receipt (fail open) or a refusal.
 */
export async function deriveSettlementCheck(
  record: RefundClaimRecord,
  deps: { store?: KvStore; lookupSale?: typeof getX402Sale; verifySettlement?: SettlementVerifier; nowMs?: number } = {},
): Promise<{ payment_known: boolean | null; check: SettlementCheckEvidence }> {
  const checked_at = new Date(deps.nowMs ?? Date.now()).toISOString();
  let sale: X402Sale | null;
  try {
    sale = await (deps.lookupSale ?? getX402Sale)(record.payment_identity, { store: deps.store });
  } catch {
    // Lookup FAILED — not "payment unknown". payment_known null:
    // whether the payment exists is itself unknown, so no decision
    // (receipt or refusal) may ground on it; claim_pending only.
    // Same rule as the fixture's RPC-down throw (x402 #4731).
    return { payment_known: null, check: { status: "unknown", source: "mirror_node",
      checked_at, transfer_match: false, detail: "sale lookup failed" } };
  }
  if (!sale) {
    return { payment_known: false, check: { status: "unknown", source: "mirror_node",
      checked_at, transfer_match: false, detail: "payment identity joins no recorded sale" } };
  }
  if (deps.verifySettlement) {
    try {
      return { payment_known: true, check: await deps.verifySettlement(sale) };
    } catch {
      return { payment_known: true, check: { status: "unknown", source: "mirror_node",
        checked_at, transfer_match: false, detail: "settlement lookup failed" } };
    }
  }
  let amount: bigint;
  try { amount = BigInt(sale.amountTinybars); } catch { amount = 0n; }
  const res = await verifyX402ListingPayment(
    { saleTx: record.payment_identity, expectedSeller: record.payee, expectedAmountTinybars: amount },
  ).catch(() => null);
  if (!res) {
    return { payment_known: true, check: { status: "unknown", source: "mirror_node",
      checked_at, transfer_match: false, detail: "settlement lookup failed" } };
  }
  if (res.ok) {
    return { payment_known: true, check: { status: "settled", source: "mirror_node", checked_at,
      payer: res.payer, payee: record.payee, amount_atomic: res.amountTinybars,
      transfer_match: true, detail: `mirror SUCCESS, consensus ${res.consensusTimestamp}` } };
  }
  return { payment_known: true, check: {
    status: res.retryable ? "unknown" : "not_settled", source: "mirror_node", checked_at,
    transfer_match: false, detail: res.reason } };
}

/** Another claim against the same settled payment that already holds a
 * receipt/paid document — the payment-level replay key. */
async function priorReceiptClaimId(store: KvStore, record: RefundClaimRecord): Promise<string | undefined> {
  const raw = await store.get(refundClaimByPaymentKey(record.payment_identity)).catch(() => null);
  let ids: string[] = []; try { ids = raw ? JSON.parse(raw) : []; } catch { ids = []; }
  for (const id of ids) {
    if (id === record.claim_id) continue;
    const other = await getRefundClaim(id, { store });
    if (other?.documents.some((d) => d.type === "claim_receipt" || d.type === "claim_paid"))
      return other.claim_id;
  }
  return undefined;
}

export async function answerRefundClaim(claimId: string, rawDoc: unknown, evidence: RefusalEvidence,
  deps: { store?: KvStore; verifySignature: ClaimSignatureVerifier;
    lookupSale?: typeof getX402Sale; verifySettlement?: SettlementVerifier; nowMs?: number }): Promise<ClaimResult> {
  const store = deps.store ?? getKvStore();
  const record = await getRefundClaim(claimId, { store });
  if (!record) return fail(404, "CLAIM_NOT_FOUND", "unknown claim_id");
  const doc = await verifyClaimDocument(rawDoc, deps.verifySignature);
  if (!doc) return fail(400, "DOCUMENT_INVALID", "signed document malformed or signature unverified");
  if (doc.claim_id !== record.claim_id || doc.payee !== record.payee
    || doc.promise_digest !== record.promise_digest
    || doc.payment_identity !== record.payment_identity
    || doc.claim_body_sha256 !== record.claim_body_sha256)
    return fail(400, "BINDING_MISMATCH", "document does not bind this claim's bytes");
  const last = record.documents[record.documents.length - 1] ?? null;
  if (last && JSON.stringify(last) === JSON.stringify(doc))
    return { ok: true, status: 200, record, replay: true };
  // Transitions: none/pending -> receipt|refusal|pending; receipt -> paid only; refusal/paid terminal.
  const allowed = !last ? doc.type !== "claim_paid"
    : last.type === "claim_pending" ? doc.type !== "claim_paid"
    : last.type === "claim_receipt" ? doc.type === "claim_paid" : false;
  if (!allowed) return fail(409, "TRANSITION_INVALID", `cannot answer ${last?.type ?? "none"} with ${doc.type}`);
  // Settlement gate (x402 #4731 field report): acceptance requires a
  // settled transfer; payment_not_settled_onchain requires a named
  // check that ran. Lookup unknown -> claim_pending only, no decision.
  const needsSettlement = doc.type === "claim_receipt" || doc.type === "claim_pending"
    || (doc.type === "claim_refusal"
      && (doc.reason_code === "payment_unknown" || doc.reason_code === "payment_not_settled_onchain"));
  let derived: { payment_known: boolean | null; check: SettlementCheckEvidence } | null = null;
  if (needsSettlement) {
    derived = await deriveSettlementCheck(record, { store, ...deps });
    if (derived.payment_known !== null) record.payment_known = derived.payment_known;
    record.settlement_check = derived.check;
    // Unknown check blocks every decision unless the payment is
    // definitively unknown (payment_known false -> payment_unknown
    // refusal may proceed). Lookup failure (null) blocks too.
    if (derived.check.status === "unknown" && derived.payment_known !== false && doc.type !== "claim_pending")
      return fail(409, "SETTLEMENT_CHECK_PENDING",
        "settlement lookup did not answer — sign claim_pending with next_check_after, not a decision");
    if (doc.type === "claim_receipt"
      && !checkClaimReceiptSettlement(doc, { ...evidence, settlement_check: derived.check }))
      return fail(400, "SETTLEMENT_NOT_VERIFIED",
        "claim_receipt requires a mirror-verified settled transfer to the payee; refund at most the settled value, only to the original payer");
  }
  if (doc.type === "claim_receipt") {
    // Replay key is the settled payment, not the claim_id (x402 #4731:
    // one payment copied into many jobs). A second claim_id against the
    // same payment_identity must not mint a second receipt — the seller
    // answers claim_already_used instead, with this as its evidence.
    const prior = await priorReceiptClaimId(store, record);
    if (prior) return fail(409, "CLAIM_ALREADY_USED",
      `payment already has a claim receipt (${prior}) — refuse claim_already_used, do not receipt twice`);
  }
  if (doc.type === "claim_refusal") {
    // Server-derived evidence overrides seller assertion where derivable.
    const ev: RefusalEvidence = { ...evidence };
    if (derived) {
      if (derived.payment_known !== null) ev.payment_known = derived.payment_known;
      ev.settlement_check = derived.check;
    }
    if (doc.reason_code === "claim_already_used") {
      ev.prior_claim_receipt_id = await priorReceiptClaimId(store, record);
    }
    if (!checkRefusalEvidence(doc, ev))
      return fail(400, "REFUSAL_EVIDENCE_INVALID", "reason_code does not join its evidence");
  }
  record.documents.push(doc);
  await save(store, record);
  return { ok: true, status: 201, record };
}

/** Public view: binding + signed documents + silence. Never claim body. */
export function publicClaimView(r: RefundClaimRecord, nowMs = Date.now()) {
  const last = r.documents[r.documents.length - 1] ?? null;
  return { ...r, status: last?.type ?? "submitted", silence: assessClaimSilence(last, nowMs),
    replay: decideClaimReplay(last, r) };
}
