/**
 * x402 refund promise — pinning, binding, and explicit absence.
 *
 * A seller MAY declare a refund promise on a published service:
 *
 *   refundPromise: {
 *     url,              // https URL of the promise document
 *     digest,           // "sha256:<hex>" of that document's bytes
 *     valid_until,      // ISO-8601 — the promise stops being true here
 *     signer_account,   // must be the seller payTo account
 *     signed_at,        // ISO-8601 — when the seller signed (pre-payment)
 *     signature,        // seller wallet signature over the sign message
 *   }
 *
 * The gaps this closes (minia2auk, x402 #4731):
 *
 * 1. PINNED DIGEST. The 402 carries the promise (url + digest) in the
 *    `voicescape/refund-promise` extension, and the settlement receipt
 *    (header + sale record) carries the same pin. A buyer can fetch the
 *    document later and check it hashes to the digest they paid under;
 *    a seller swapping the document after payment changes the hash, not
 *    history.
 * 2. BOUND TO payTo. The promise only counts when signer_account is the
 *    exact payTo account that receives the settlement (100% on this
 *    rail, 98% net after the 2% forward). A promise signed by any other
 *    account — a page, a platform, a stranger — reads as no promise.
 * 3. SELLER-SIGNED BEFORE PAYMENT. The signature covers url, digest,
 *    valid_until, signer, and signed_at (buildRefundPromiseSignMessage),
 *    and signed_at must be at or before the 402 evaluation time. A
 *    promise minted after the buyer paid can never be backdated into
 *    the receipt.
 * 4. EXPLICIT ABSENCE. No usable promise is said out loud:
 *    { status: "none", reason, pay_to, evaluated_at, amount_tinybars }
 *    with NO url and NO digest keys — never an empty string, never a
 *    missing field a reader could mistake for "not checked". (Sale
 *    records written before this feature carry refundPromise: null —
 *    "not recorded", which is a different fact from "none".)
 * 5. valid_until EVALUATED AT 402 TIME. Expiry is judged at the moment
 *    the 402 was issued (evaluated_at), and that pin is carried into
 *    the receipt via the client's extension echo. A promise that was
 *    live at 402 time but expires during the payment window still
 *    counts for that payment; one already expired at 402 time does not.
 *    A carried pin is only accepted inside the payment window
 *    (maxTimeoutSeconds + skew), bound to the same payTo and amount,
 *    with its signature re-verified standalone — so forging an old
 *    evaluated_at gains at most the window an honest flow needs.
 * 6. DIRECTORY RE-CHECK IS OPTIONAL FRESHNESS, NEVER A SETTLEMENT
 *    DEPENDENCY. Settlement never re-reads the directory/page to decide
 *    whether the promise counts: the carried pin verifies on its own
 *    (seller signature + payTo binding). checkRefundPromiseFreshness
 *    exists for display ("the seller has since changed/removed this")
 *    and its result must never block, unwind, or re-grade a settled
 *    payment. Likewise a mirror-node outage while verifying the seller
 *    signature degrades the promise to explicit "none" — it never
 *    blocks settlement.
 *
 * Pure except for the injected signature verifier (the route supplies
 * the mirror-node key check, same machinery as signed page updates).
 * This module signs nothing and holds no key.
 */

/** Extension key carrying the pin in the 402 (PaymentRequired.extensions). */
export const REFUND_PROMISE_EXTENSION_KEY = "voicescape/refund-promise";

/** Receipt header carrying the same pin as JSON after settlement. */
export const REFUND_PROMISE_RECEIPT_HEADER = "X-Voicescape-Refund-Promise";

/** Clock-skew allowance for a carried pin's evaluated_at, ms. */
export const REFUND_PROMISE_CLOCK_SKEW_MS = 60_000;

const ACCOUNT_ID_RE = /^0\.0\.\d+$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const SIGNATURE_RE = /^[0-9a-f]{128}$/; // 64-byte Ed25519 / secp256k1 compact

export interface DeclaredRefundPromise {
  url: string;
  digest: string;
  valid_until: string;
  signer_account: string;
  signed_at: string;
  signature: string;
}

export type RefundPromiseNoneReason =
  | "not-declared"
  | "malformed"
  | "signer-not-payto"
  | "signed-after-evaluation"
  | "expired-at-evaluation"
  | "signature-unverified";

export type PinnedRefundPromise =
  | {
      status: "promised";
      url: string;
      digest: string;
      /** The payTo account that receives the settlement — the bound seller. */
      pay_to: string;
      signer_account: string;
      signed_at: string;
      signature: string;
      valid_until: string;
      /** When valid_until was evaluated — the 402 issuance time. */
      evaluated_at: string;
      amount_tinybars: string;
    }
  | {
      status: "none";
      reason: RefundPromiseNoneReason;
      pay_to: string;
      evaluated_at: string;
      amount_tinybars: string;
      // Deliberately NO url / digest keys: absence is explicit, and a
      // reader must never find a stale url/digest next to "none".
    };

/** Verifies the seller's wallet signature. Injected; false = unverified. */
export type RefundPromiseSignatureVerifier = (args: {
  message: string;
  signature: string;
  signerAccount: string;
}) => Promise<boolean>;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseIsoMs(v: unknown): number | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The exact message the seller signs. Human-readable, same shape as the
 * receipt / page-update sign messages. Every promise field is bound:
 * changing the url, digest, valid_until, signer, or signed_at after
 * signing invalidates the signature.
 */
export function buildRefundPromiseSignMessage(p: {
  url: string;
  digest: string;
  valid_until: string;
  signer_account: string;
  signed_at: string;
}): string {
  return [
    "Voicescape refund promise:",
    "",
    `Promise: ${p.url}`,
    `Digest: ${p.digest}`,
    `Valid until: ${p.valid_until}`,
    `Seller (payTo): ${p.signer_account}`,
    `Signed at: ${p.signed_at}`,
  ].join("\n");
}

/**
 * Structural parse of a declared promise (page JSON / directory data is
 * untrusted). Null on anything malformed — https only, no URL
 * credentials, sha256 digest, parseable dates, 0.0.x signer, 64-byte
 * hex signature. Semantic checks (payTo binding, timing, signature)
 * live in evaluateRefundPromise.
 */
export function parseDeclaredRefundPromise(raw: unknown): DeclaredRefundPromise | null {
  if (!isRecord(raw)) return null;
  const { url, digest, valid_until, signer_account, signed_at, signature } = raw;
  if (typeof url !== "string" || typeof digest !== "string") return null;
  if (typeof signer_account !== "string" || !ACCOUNT_ID_RE.test(signer_account)) return null;
  if (!DIGEST_RE.test(digest)) return null;
  if (parseIsoMs(valid_until) === null || parseIsoMs(signed_at) === null) return null;
  if (typeof signature !== "string") return null;
  const sig = signature.trim().toLowerCase().replace(/^0x/, "");
  if (!SIGNATURE_RE.test(sig)) return null;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return null;
  }
  if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password) return null;
  return {
    url: parsedUrl.toString(),
    digest,
    valid_until: valid_until as string,
    signer_account,
    signed_at: signed_at as string,
    signature: sig,
  };
}

function nonePin(
  reason: RefundPromiseNoneReason,
  payTo: string,
  evaluatedAtMs: number,
  amountTinybars: string,
): PinnedRefundPromise {
  return {
    status: "none",
    reason,
    pay_to: payTo,
    evaluated_at: new Date(evaluatedAtMs).toISOString(),
    amount_tinybars: amountTinybars,
  };
}

export interface EvaluateRefundPromiseArgs {
  /** Raw declared promise from the service record, or null/undefined. */
  declared: unknown;
  /** The payTo account that will receive this settlement. */
  payTo: string;
  amountTinybars: string;
  /** 402 issuance time — valid_until and signed_at are judged here. */
  evaluatedAtMs: number;
  verifySignature: RefundPromiseSignatureVerifier;
}

/**
 * Evaluate a declared promise at 402 time into a pin. Never throws and
 * never blocks settlement: every failure is an explicit "none" pin with
 * a reason, so the buyer sees the absence BEFORE paying.
 */
export async function evaluateRefundPromise(
  args: EvaluateRefundPromiseArgs,
): Promise<PinnedRefundPromise> {
  const { declared, payTo, amountTinybars, evaluatedAtMs } = args;
  if (declared === null || declared === undefined) {
    return nonePin("not-declared", payTo, evaluatedAtMs, amountTinybars);
  }
  const promise = parseDeclaredRefundPromise(declared);
  if (!promise) return nonePin("malformed", payTo, evaluatedAtMs, amountTinybars);
  // Bound to the account that receives the money — checked before the
  // signature so a stranger's valid signature still reads as none.
  if (promise.signer_account !== payTo) {
    return nonePin("signer-not-payto", payTo, evaluatedAtMs, amountTinybars);
  }
  // Seller-signed before payment: signed_at must not be after the 402.
  if ((parseIsoMs(promise.signed_at) as number) > evaluatedAtMs) {
    return nonePin("signed-after-evaluation", payTo, evaluatedAtMs, amountTinybars);
  }
  // valid_until judged at 402 time, not settlement or read time.
  if ((parseIsoMs(promise.valid_until) as number) <= evaluatedAtMs) {
    return nonePin("expired-at-evaluation", payTo, evaluatedAtMs, amountTinybars);
  }
  let verified = false;
  try {
    verified = await args.verifySignature({
      message: buildRefundPromiseSignMessage(promise),
      signature: promise.signature,
      signerAccount: promise.signer_account,
    });
  } catch {
    verified = false; // mirror down etc. — degrade to none, never block.
  }
  if (!verified) return nonePin("signature-unverified", payTo, evaluatedAtMs, amountTinybars);
  return {
    status: "promised",
    url: promise.url,
    digest: promise.digest,
    pay_to: payTo,
    signer_account: promise.signer_account,
    signed_at: promise.signed_at,
    signature: promise.signature,
    valid_until: promise.valid_until,
    evaluated_at: new Date(evaluatedAtMs).toISOString(),
    amount_tinybars: amountTinybars,
  };
}

/** Structural parse of a pin (carried echo / stored sale record). */
export function parsePinnedRefundPromise(raw: unknown): PinnedRefundPromise | null {
  if (!isRecord(raw)) return null;
  const evaluatedMs = parseIsoMs(raw.evaluated_at);
  if (evaluatedMs === null) return null;
  if (typeof raw.pay_to !== "string" || !ACCOUNT_ID_RE.test(raw.pay_to)) return null;
  if (typeof raw.amount_tinybars !== "string" || !/^\d+$/.test(raw.amount_tinybars)) return null;
  if (raw.status === "none") {
    const reasons: RefundPromiseNoneReason[] = [
      "not-declared",
      "malformed",
      "signer-not-payto",
      "signed-after-evaluation",
      "expired-at-evaluation",
      "signature-unverified",
    ];
    if (!reasons.includes(raw.reason as RefundPromiseNoneReason)) return null;
    // A "none" pin carrying a url/digest is contradictory — reject it
    // rather than letting a stale digest ride next to an absence.
    if ("url" in raw || "digest" in raw) return null;
    return {
      status: "none",
      reason: raw.reason as RefundPromiseNoneReason,
      pay_to: raw.pay_to,
      evaluated_at: raw.evaluated_at as string,
      amount_tinybars: raw.amount_tinybars,
    };
  }
  if (raw.status === "promised") {
    const declared = parseDeclaredRefundPromise(raw);
    if (!declared) return null;
    if (declared.signer_account !== raw.pay_to) return null;
    return {
      status: "promised",
      url: declared.url,
      digest: declared.digest,
      pay_to: raw.pay_to,
      signer_account: declared.signer_account,
      signed_at: declared.signed_at,
      signature: declared.signature,
      valid_until: declared.valid_until,
      evaluated_at: raw.evaluated_at as string,
      amount_tinybars: raw.amount_tinybars,
    };
  }
  return null;
}

/**
 * Accept a pin carried back by the buyer (extension echo from the 402)
 * for the receipt. The directory is NOT re-read: a promised pin
 * verifies standalone (signature + payTo + amount + timing), so a
 * seller editing/removing the declaration after issuing the 402 cannot
 * erase what the buyer paid under. The pin must be from inside the
 * payment window — an older pin is stale and the caller re-evaluates
 * fresh instead. Null = do not carry; re-evaluate at now.
 */
export async function acceptCarriedRefundPromise(args: {
  carried: unknown;
  payTo: string;
  amountTinybars: string;
  nowMs: number;
  /** Payment window the 402 allowed (maxTimeoutSeconds * 1000). */
  maxAgeMs: number;
  verifySignature: RefundPromiseSignatureVerifier;
}): Promise<PinnedRefundPromise | null> {
  const pin = parsePinnedRefundPromise(args.carried);
  if (!pin) return null;
  if (pin.pay_to !== args.payTo || pin.amount_tinybars !== args.amountTinybars) return null;
  const evaluatedMs = parseIsoMs(pin.evaluated_at) as number;
  if (evaluatedMs > args.nowMs + REFUND_PROMISE_CLOCK_SKEW_MS) return null;
  if (args.nowMs - evaluatedMs > args.maxAgeMs + REFUND_PROMISE_CLOCK_SKEW_MS) return null;
  if (pin.status === "none") return pin; // buyer saw explicit absence; keep it.
  // Timing as judged at 402 time (evaluated_at), not at settlement.
  if ((parseIsoMs(pin.signed_at) as number) > evaluatedMs) return null;
  if ((parseIsoMs(pin.valid_until) as number) <= evaluatedMs) return null;
  let verified = false;
  try {
    verified = await args.verifySignature({
      message: buildRefundPromiseSignMessage(pin),
      signature: pin.signature,
      signerAccount: pin.signer_account,
    });
  } catch {
    verified = false;
  }
  return verified ? pin : null;
}

/**
 * The one call the gateway makes per request: carry the 402 pin when
 * the buyer echoes a valid one, otherwise evaluate the currently
 * declared promise at now (this request IS the 402 for unpaid calls).
 */
export async function resolveRefundPromisePin(args: {
  declared: unknown;
  carried: unknown;
  payTo: string;
  amountTinybars: string;
  nowMs: number;
  maxAgeMs: number;
  verifySignature: RefundPromiseSignatureVerifier;
}): Promise<PinnedRefundPromise> {
  const carried = await acceptCarriedRefundPromise(args);
  if (carried) return carried;
  return evaluateRefundPromise({
    declared: args.declared,
    payTo: args.payTo,
    amountTinybars: args.amountTinybars,
    evaluatedAtMs: args.nowMs,
    verifySignature: args.verifySignature,
  });
}

/**
 * Pull the carried pin out of a PAYMENT-SIGNATURE / X-Payment header
 * (base64 JSON PaymentPayload; extensions echo under our key, either
 * as { info: pin } — the x402 extension convention — or the pin bare).
 * Null on anything unparseable; never throws.
 */
export function extractCarriedRefundPromise(paymentHeader: string | null | undefined): unknown {
  if (!paymentHeader) return null;
  try {
    const payload = JSON.parse(Buffer.from(paymentHeader, "base64").toString("utf8")) as unknown;
    if (!isRecord(payload) || !isRecord(payload.extensions)) return null;
    const ext = payload.extensions[REFUND_PROMISE_EXTENSION_KEY];
    if (isRecord(ext) && "info" in ext) return ext.info;
    return ext ?? null;
  } catch {
    return null;
  }
}

/** The 402 extension value for a pin (x402 { info } convention). */
export function refundPromiseExtension(pin: PinnedRefundPromise): { info: PinnedRefundPromise } {
  return { info: pin };
}

/** Receipt header value: the pin as JSON (url is URL-normalized ASCII). */
export function refundPromiseReceiptHeaderValue(pin: PinnedRefundPromise): string {
  return JSON.stringify(pin);
}

export type RefundPromiseFreshness = "current" | "changed" | "removed" | "not-applicable";

/**
 * OPTIONAL directory freshness check for display only. Compares a
 * settled pin against what the directory/page declares NOW. The result
 * describes the present; it must never block settlement, unwind a
 * payment, or re-grade the receipt — the pin the buyer paid under
 * stands regardless (settlementDependency is literally false).
 */
export function checkRefundPromiseFreshness(
  pin: PinnedRefundPromise,
  currentDeclared: unknown,
): { freshness: RefundPromiseFreshness; settlementDependency: false } {
  if (pin.status === "none") return { freshness: "not-applicable", settlementDependency: false };
  if (currentDeclared === null || currentDeclared === undefined) {
    return { freshness: "removed", settlementDependency: false };
  }
  const current = parseDeclaredRefundPromise(currentDeclared);
  if (!current) return { freshness: "changed", settlementDependency: false };
  const same =
    current.url === pin.url &&
    current.digest === pin.digest &&
    current.valid_until === pin.valid_until &&
    current.signer_account === pin.signer_account;
  return { freshness: same ? "current" : "changed", settlementDependency: false };
}
