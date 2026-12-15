/**
 * Refund claim documents — signed receipt / refusal / pending / paid.
 *
 * Closes the refused-claim gap (imokokok + minia2auk, x402 #4731):
 * a seller who answers a refund claim answers with ONE of three signed
 * documents, all under the same key anchor as the promise (the seller
 * payTo account that received the money):
 *
 *   claim_receipt  accepted — binds a transfer_deadline
 *   claim_refusal  decided — closed reason_code, each code checkable
 *                  against signed bytes (never free-form "no")
 *   claim_pending  signed ack — next_check_after / expires_at
 *
 * Accepting is not paying: a claim_receipt is followed by claim_paid,
 * keyed on claim_id and carrying the transfer identity, or the missed
 * deadline is itself checkable.
 *
 * Silence semantics, stated plainly:
 * - Silence past expires_at AFTER a signed claim_pending is a
 *   checkable missed obligation (assessClaimSilence).
 * - No response at all is UNPROVABLE from bytes alone — a buyer-side
 *   signed request shows a request was made, not that the seller
 *   received it. It gets no reason_code pretending otherwise
 *   (NO_RESPONSE_UNPROVABLE).
 *
 * Every document binds the bytes it is about: promise_digest (which
 * promise), payee, payment_identity, claim_id, claim_body_sha256 (the
 * exact claim the buyer sent — a seller cannot assert malformedness
 * against different bytes), and policy_version. The sign message is
 * domain-separated per document type, so a signature harvested for
 * one type cannot be replayed as another, and changing any bound
 * field invalidates it.
 *
 * Pure and dependency-free, shared browser/server like
 * refund-promise.ts: it signs nothing and holds no key. The seller
 * signs in their own wallet; verification injects the mirror-node key
 * check. A refund remains a new transfer from the seller's payout
 * account — never a reversal, never platform custody.
 */

export const REFUND_CLAIM_POLICY_VERSION = "refund-claim-v1";

/** Closed refusal vocabulary — each code checkable against signed bytes. */
export const CLAIM_REFUSAL_REASON_CODES = [
  "claim_after_window", // decided_at vs the signed payment timestamp + window
  "path_out_of_scope", // literal path vs the promise scope
  "payment_unknown", // payment_identity must join a published receipt
  "payment_not_settled_onchain", // known payment, named chain check found no settled transfer
  "claim_already_used", // must join a prior claim receipt
  "amount_exceeds_cap", // claim amount vs the promise cap, atomic units
] as const;
export type ClaimRefusalReasonCode = (typeof CLAIM_REFUSAL_REASON_CODES)[number];

/** Fields every claim document binds, whatever its type. */
export interface ClaimBinding {
  /** sha256:<hex> of the promise document the buyer paid under. */
  promise_digest: string;
  /** Seller payTo account that received the payment — the key anchor. */
  payee: string;
  /** Payment identity joining the published receipt (e.g. tx id). */
  payment_identity: string;
  claim_id: string;
  /** sha256:<hex> of the exact claim body bytes the buyer sent. */
  claim_body_sha256: string;
  policy_version: typeof REFUND_CLAIM_POLICY_VERSION;
  /** Must equal payee — same key anchor as the promise. */
  signer_account: string;
  /** Seller wallet signature over buildClaimSignMessage. */
  signature: string;
}

export type ClaimReceipt = ClaimBinding & {
  type: "claim_receipt";
  decided_at: string;
  /** Acceptance binds a deadline; past it unpaid is checkable. */
  transfer_deadline: string;
};
export type ClaimRefusal = ClaimBinding & {
  type: "claim_refusal";
  decided_at: string;
  reason_code: ClaimRefusalReasonCode;
};
export type ClaimPending = ClaimBinding & {
  type: "claim_pending";
  decided_at: string;
  next_check_after: string;
  expires_at: string;
};
export type ClaimPaid = ClaimBinding & {
  type: "claim_paid";
  paid_at: string;
  /** Transfer identity (tx id / hash) of the refund transfer. */
  transfer_identity: string;
};
export type ClaimDocument = ClaimReceipt | ClaimRefusal | ClaimPending | ClaimPaid;
/** A claim document before the seller signs it (distributive Omit). */
export type UnsignedClaimDocument = ClaimDocument extends infer D
  ? D extends ClaimDocument
    ? Omit<D, "signature">
    : never
  : never;

/**
 * No response at all: explicitly unprovable, and deliberately NOT a
 * reason_code. Buyer-side proof of submission shows a request was
 * made, not that the seller received it.
 */
export const NO_RESPONSE_UNPROVABLE = {
  status: "no-response",
  provable: false,
  note: "No signed document exists; silence without a prior claim_pending ack cannot be proven from bytes alone.",
} as const;

const ACCOUNT_ID_RE = /^0\.0\.\d+$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const SIGNATURE_RE = /^[0-9a-f]{128}$/;
const MAX_ID_LEN = 256;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function parseIsoMs(v: unknown): number | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}
function isId(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0 && v.length <= MAX_ID_LEN && !/[\r\n]/.test(v);
}

/** sha256 digest of the exact claim body bytes, "sha256:<hex>". */
export async function claimBodyDigest(body: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const hex = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  return `sha256:${hex}`;
}

const TYPE_LABEL: Record<ClaimDocument["type"], string> = {
  claim_receipt: "Voicescape refund claim receipt (accepted):",
  claim_refusal: "Voicescape refund claim refusal:",
  claim_pending: "Voicescape refund claim pending:",
  claim_paid: "Voicescape refund claim paid:",
};

/**
 * The exact message the seller signs. Domain-separated per type and
 * binding every field — changing the promise, payee, payment, claim
 * body, reason, deadline, or transfer after signing invalidates it.
 */
export function buildClaimSignMessage(doc: UnsignedClaimDocument): string {
  const lines = [
    TYPE_LABEL[doc.type],
    "",
    `Promise digest: ${doc.promise_digest}`,
    `Seller (payTo): ${doc.payee}`,
    `Payment: ${doc.payment_identity}`,
    `Claim: ${doc.claim_id}`,
    `Claim body: ${doc.claim_body_sha256}`,
    `Policy: ${doc.policy_version}`,
  ];
  if (doc.type === "claim_receipt") {
    lines.push(`Decided at: ${doc.decided_at}`, `Transfer deadline: ${doc.transfer_deadline}`);
  } else if (doc.type === "claim_refusal") {
    lines.push(`Decided at: ${doc.decided_at}`, `Reason: ${doc.reason_code}`);
  } else if (doc.type === "claim_pending") {
    lines.push(
      `Decided at: ${doc.decided_at}`,
      `Next check after: ${doc.next_check_after}`,
      `Expires at: ${doc.expires_at}`,
    );
  } else {
    lines.push(`Paid at: ${doc.paid_at}`, `Transfer: ${doc.transfer_identity}`);
  }
  return lines.join("\n");
}

/**
 * Structural parse of an untrusted claim document. Null on anything
 * malformed: unknown type, free-form reason_code, signer != payee,
 * bad digest/signature, or incoherent times (deadline/expiry must be
 * after the decision). Signature verification is separate (injected).
 */
export function parseClaimDocument(raw: unknown): ClaimDocument | null {
  if (!isRecord(raw)) return null;
  const { type, promise_digest, payee, payment_identity, claim_id, claim_body_sha256 } = raw;
  if (type !== "claim_receipt" && type !== "claim_refusal" && type !== "claim_pending" && type !== "claim_paid") return null;
  if (typeof promise_digest !== "string" || !DIGEST_RE.test(promise_digest)) return null;
  if (typeof claim_body_sha256 !== "string" || !DIGEST_RE.test(claim_body_sha256)) return null;
  if (typeof payee !== "string" || !ACCOUNT_ID_RE.test(payee)) return null;
  if (!isId(payment_identity) || !isId(claim_id)) return null;
  if (raw.policy_version !== REFUND_CLAIM_POLICY_VERSION) return null;
  // Same key anchor as the promise: only the payee's signature counts.
  if (raw.signer_account !== payee) return null;
  if (typeof raw.signature !== "string") return null;
  const signature = raw.signature.trim().toLowerCase().replace(/^0x/, "");
  if (!SIGNATURE_RE.test(signature)) return null;
  const binding: ClaimBinding = {
    promise_digest, payee, payment_identity, claim_id, claim_body_sha256,
    policy_version: REFUND_CLAIM_POLICY_VERSION, signer_account: payee, signature,
  };
  if (type === "claim_paid") {
    if (parseIsoMs(raw.paid_at) === null || !isId(raw.transfer_identity)) return null;
    return { ...binding, type, paid_at: raw.paid_at as string, transfer_identity: raw.transfer_identity };
  }
  const decidedMs = parseIsoMs(raw.decided_at);
  if (decidedMs === null) return null;
  const decided_at = raw.decided_at as string;
  if (type === "claim_receipt") {
    const deadlineMs = parseIsoMs(raw.transfer_deadline);
    if (deadlineMs === null || deadlineMs <= decidedMs) return null;
    return { ...binding, type, decided_at, transfer_deadline: raw.transfer_deadline as string };
  }
  if (type === "claim_refusal") {
    if (!CLAIM_REFUSAL_REASON_CODES.includes(raw.reason_code as ClaimRefusalReasonCode)) return null;
    return { ...binding, type, decided_at, reason_code: raw.reason_code as ClaimRefusalReasonCode };
  }
  const nextMs = parseIsoMs(raw.next_check_after);
  const expiresMs = parseIsoMs(raw.expires_at);
  if (nextMs === null || expiresMs === null) return null;
  if (nextMs < decidedMs || expiresMs <= nextMs) return null;
  return {
    ...binding, type, decided_at,
    next_check_after: raw.next_check_after as string,
    expires_at: raw.expires_at as string,
  };
}

/** Verifies the seller's wallet signature. Injected; false = unverified. */
export type ClaimSignatureVerifier = (args: {
  message: string;
  signature: string;
  signerAccount: string;
}) => Promise<boolean>;

/** Parse + signature-check a claim document. Null = not a valid signed answer. */
export async function verifyClaimDocument(
  raw: unknown,
  verifySignature: ClaimSignatureVerifier,
): Promise<ClaimDocument | null> {
  const doc = parseClaimDocument(raw);
  if (!doc) return null;
  let verified = false;
  try {
    verified = await verifySignature({
      message: buildClaimSignMessage(doc),
      signature: doc.signature,
      signerAccount: doc.signer_account,
    });
  } catch {
    verified = false;
  }
  return verified ? doc : null;
}

export type ClaimSilenceAssessment =
  | { status: "awaiting"; provable: true }
  | { status: "missed-obligation"; provable: true; expired_at: string }
  | typeof NO_RESPONSE_UNPROVABLE;

/**
 * What silence means, given the last signed document (or none).
 * Only silence past a signed claim_pending expiry is a checkable
 * missed obligation; no document at all stays unprovable.
 */
export function assessClaimSilence(
  lastDocument: ClaimDocument | null,
  nowMs: number,
): ClaimSilenceAssessment {
  if (!lastDocument) return NO_RESPONSE_UNPROVABLE;
  if (lastDocument.type === "claim_pending" && nowMs > (parseIsoMs(lastDocument.expires_at) as number)) {
    return { status: "missed-obligation", provable: true, expired_at: lastDocument.expires_at };
  }
  if (lastDocument.type === "claim_receipt" && nowMs > (parseIsoMs(lastDocument.transfer_deadline) as number)) {
    // Accepted but never paid by its own signed deadline.
    return { status: "missed-obligation", provable: true, expired_at: lastDocument.transfer_deadline };
  }
  return { status: "awaiting", provable: true };
}

/**
 * Named on-chain settlement check (x402 #4731, hypeprinter007-stack
 * field report): "paid" is a chain fact, not a database row or a
 * middleware success. A check that could not run is "unknown" —
 * never settled, never not-settled — and the only honest signed
 * answer while unknown is claim_pending.
 */
export interface SettlementCheckEvidence {
  status: "settled" | "not_settled" | "unknown";
  /** Where the check ran — named, so a stranger can re-run it. */
  source: "mirror_node" | "rpc";
  checked_at: string;
  /** Original payer, read from the settled transfer (never asserted). */
  payer?: string;
  /** Payee the settled transfer credited. */
  payee?: string;
  /** Value that actually transferred, atomic units, decimal string. */
  amount_atomic?: string;
  /** Whether a transfer matching the payment identity was found. */
  transfer_match: boolean;
  /** Human-readable check outcome (result / reason), for the record. */
  detail?: string;
}

/** Evidence a refusal reason must join to be checkable, not just signed. */
export interface RefusalEvidence {
  /** Signed payment timestamp + promise window end (ISO), for claim_after_window. */
  window_end?: string;
  /** Literal request path + promise scope paths, for path_out_of_scope. */
  request_path?: string;
  scope_paths?: string[];
  /** Whether payment_identity joins a published receipt, for payment_unknown. */
  payment_known?: boolean;
  /** Named chain check, for payment_not_settled_onchain / claim_receipt. */
  settlement_check?: SettlementCheckEvidence;
  /** Refund amount (atomic) + recipient, checked against settled value/payer. */
  refund_amount_atomic?: string;
  refund_to?: string;
  /** Prior claim receipt id, for claim_already_used. */
  prior_claim_receipt_id?: string;
  /** Atomic-unit amounts as decimal strings, for amount_exceeds_cap. */
  claim_amount_atomic?: string;
  cap_amount_atomic?: string;
}

/**
 * A signed refusal with a reason that does not check out against the
 * evidence is a signature over "no" — this returns false for it.
 * Missing evidence also fails: the code must join signed bytes.
 */
export function checkRefusalEvidence(doc: ClaimRefusal, ev: RefusalEvidence): boolean {
  switch (doc.reason_code) {
    case "claim_after_window": {
      const endMs = parseIsoMs(ev.window_end);
      return endMs !== null && (parseIsoMs(doc.decided_at) as number) > endMs;
    }
    case "path_out_of_scope": {
      if (!ev.request_path || !ev.scope_paths?.length) return false;
      // Literal whole-segment match, trailing slash only normalization.
      const norm = (p: string) => (p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p);
      const req = norm(ev.request_path);
      return !ev.scope_paths.some((s) => req === norm(s) || req.startsWith(`${norm(s)}/`));
    }
    case "payment_unknown":
      return ev.payment_known === false;
    case "payment_not_settled_onchain": {
      // Distinct from payment_unknown: the payment is known, and a
      // named chain check ran and found no settled transfer. An
      // "unknown" (lookup failed) check can never ground this refusal.
      const c = ev.settlement_check;
      return ev.payment_known === true && !!c && c.status === "not_settled"
        && c.transfer_match === false
        && (c.source === "mirror_node" || c.source === "rpc")
        && parseIsoMs(c.checked_at) !== null;
    }
    case "claim_already_used":
      return isId(ev.prior_claim_receipt_id);
    case "amount_exceeds_cap": {
      if (!/^\d+$/.test(ev.claim_amount_atomic ?? "") || !/^\d+$/.test(ev.cap_amount_atomic ?? "")) return false;
      return BigInt(ev.claim_amount_atomic as string) > BigInt(ev.cap_amount_atomic as string);
    }
  }
}

/**
 * A claim_receipt (acceptance) requires settled-transfer evidence:
 * a named chain check found a transfer to this payee, the refund is
 * at most the value that actually transferred, and it goes only to
 * the original payer. Unknown / not-settled / missing evidence all
 * fail — acceptance on an unverified payment is the fail-open hole.
 * Refund amount/recipient default to the full settled value back to
 * the payer when not stated; when stated they must join the check.
 */
export function checkClaimReceiptSettlement(doc: ClaimReceipt, ev: RefusalEvidence): boolean {
  const c = ev.settlement_check;
  if (!c || c.status !== "settled" || c.transfer_match !== true) return false;
  if (c.source !== "mirror_node" && c.source !== "rpc") return false;
  if (parseIsoMs(c.checked_at) === null) return false;
  if (!c.payer || !ACCOUNT_ID_RE.test(c.payer)) return false;
  if (c.payee !== doc.payee) return false;
  if (!/^\d+$/.test(c.amount_atomic ?? "") || BigInt(c.amount_atomic as string) <= 0n) return false;
  const refundTo = ev.refund_to ?? c.payer;
  if (refundTo !== c.payer) return false;
  const refundAmount = ev.refund_amount_atomic ?? c.amount_atomic;
  if (!/^\d+$/.test(refundAmount ?? "")) return false;
  const refund = BigInt(refundAmount as string);
  return refund > 0n && refund <= BigInt(c.amount_atomic as string);
}

/**
 * Single-use claims: replay of the same claim_id with the same body
 * returns the original document (idempotent, no second transfer); a
 * different claim against a consumed payment is claim_already_used.
 */
export function decideClaimReplay(
  existing: ClaimDocument | null,
  incoming: { claim_id: string; claim_body_sha256: string },
): "new" | "idempotent-replay" | "claim_already_used" {
  if (!existing) return "new";
  if (existing.claim_id === incoming.claim_id && existing.claim_body_sha256 === incoming.claim_body_sha256) {
    return "idempotent-replay";
  }
  return "claim_already_used";
}
