/**
 * Seller refund promise — shared (browser + server) primitives.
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
 * This module is the ONE definition of the declared shape, the exact
 * sign message, the canonical promise document the seller UI pins to
 * IPFS, and draft validation — imported by the builder UI (browser),
 * the page schema, and the server evaluator
 * (lib/server/x402-refund-promise.ts, which re-exports these and adds
 * the 402-time pinning rules). Pure and dependency-free: it signs
 * nothing, holds no key, and never sees one. The seller signs in their
 * own wallet; a refund is a NEW transfer from the seller's payout
 * (payTo) account, never a reversal and never platform custody.
 */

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
 * live in the server evaluator.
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

/* ------------------------------------------------------------------ */
/* Seller draft (builder UI)                                           */
/* ------------------------------------------------------------------ */

export const REFUND_PROMISE_TERMS_MIN = 20;
export const REFUND_PROMISE_TERMS_MAX = 2000;
export const REFUND_PROMISE_WINDOW_DAYS_MIN = 1;
export const REFUND_PROMISE_WINDOW_DAYS_MAX = 90;
/** A promise may be declared at most this far ahead; renew to extend. */
export const REFUND_PROMISE_MAX_VALID_MS = 366 * 24 * 3600_000;

export interface RefundPromiseDraft {
  /** Plain-language refund terms, in the seller's own words. */
  terms: string;
  /** Days after a purchase during which the buyer may claim. */
  windowDays: number;
  /** ISO date (yyyy-mm-dd) or datetime the promise stops being true. */
  validUntil: string;
}

/**
 * Validate a seller draft before anything is pinned or signed.
 * Returns a plain-language error, or null when the draft is signable.
 * `nowMs` is injected so tests (and the 402 evaluator's clock) agree.
 */
export function validateRefundPromiseDraft(
  draft: RefundPromiseDraft,
  nowMs: number,
): string | null {
  const terms = draft.terms.trim();
  if (terms.length < REFUND_PROMISE_TERMS_MIN) {
    return `Write your refund terms in plain words (at least ${REFUND_PROMISE_TERMS_MIN} characters) — what counts as a failed delivery, and how a buyer asks.`;
  }
  if (terms.length > REFUND_PROMISE_TERMS_MAX) {
    return `Refund terms are too long (max ${REFUND_PROMISE_TERMS_MAX} characters).`;
  }
  if (
    !Number.isInteger(draft.windowDays) ||
    draft.windowDays < REFUND_PROMISE_WINDOW_DAYS_MIN ||
    draft.windowDays > REFUND_PROMISE_WINDOW_DAYS_MAX
  ) {
    return `Refund window must be ${REFUND_PROMISE_WINDOW_DAYS_MIN}–${REFUND_PROMISE_WINDOW_DAYS_MAX} days.`;
  }
  const validMs = parseIsoMs(draft.validUntil);
  if (validMs === null) return "Pick the date this promise is good until.";
  if (validMs <= nowMs) return "That date is already past — pick a future date.";
  if (validMs - nowMs > REFUND_PROMISE_MAX_VALID_MS) {
    return "A promise can run at most a year — pick a sooner date and renew it later.";
  }
  return null;
}

/** Normalize a draft validUntil (date input) to an ISO-8601 instant (end of day UTC). */
export function refundPromiseValidUntilIso(validUntil: string): string {
  const v = validUntil.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return `${v}T23:59:59.000Z`;
  return new Date(v).toISOString();
}

/**
 * The canonical promise document. The seller UI pins EXACTLY these
 * bytes to IPFS and digests them; the buyer fetches the document at
 * the pinned URL and checks it hashes to the digest in their receipt.
 * Deterministic for a given draft + seller + service, so re-pinning an
 * unchanged promise returns the same document (and the same CID).
 * States the no-custody shape plainly: a refund is a new transfer
 * from the seller's payout account, not a reversal, and Voicescape
 * never holds the money.
 */
export function buildRefundPromiseDocument(args: {
  serviceName: string;
  sellerAccount: string;
  draft: RefundPromiseDraft;
}): string {
  const validUntil = refundPromiseValidUntilIso(args.draft.validUntil);
  return [
    "Voicescape seller refund promise",
    "",
    `Service: ${args.serviceName.trim()}`,
    `Seller (payTo): ${args.sellerAccount}`,
    `Refund window: ${args.draft.windowDays} day${args.draft.windowDays === 1 ? "" : "s"} after purchase`,
    `Valid until: ${validUntil}`,
    "",
    "Terms:",
    args.draft.terms.trim(),
    "",
    "How a refund works: a refund is a new transfer from the seller's",
    "payout account above to the buyer — not a reversal of the original",
    "payment. Voicescape does not hold the money and cannot refund on",
    "the seller's behalf; this promise is the seller's own commitment,",
    "signed by the seller's wallet and pinned by digest in the buyer's",
    "payment receipt.",
    "",
  ].join("\n");
}

/** sha256 digest of the document's exact UTF-8 bytes, "sha256:<hex>". */
export async function refundPromiseDigest(documentText: string): Promise<string> {
  const bytes = new TextEncoder().encode(documentText);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  return `sha256:${hex}`;
}

export type RefundPromiseUiStatus =
  | "none" // nothing declared — receipts read explicit "none"
  | "live" // declared, signer matches the connected wallet, not expired
  | "expired" // declared but valid_until has passed — renew
  | "signer-mismatch" // declared by a different account than connected
  | "malformed"; // something is stored but it does not parse

/**
 * What the builder shows for a service's declared promise. Structural
 * + timing only — signature verification happens server-side at 402
 * time against the mirror node; the UI never claims "verified".
 */
export function refundPromiseUiStatus(
  declared: unknown,
  connectedAccount: string | null,
  nowMs: number,
): { status: RefundPromiseUiStatus; promise: DeclaredRefundPromise | null } {
  if (declared === null || declared === undefined) return { status: "none", promise: null };
  const promise = parseDeclaredRefundPromise(declared);
  if (!promise) return { status: "malformed", promise: null };
  if (connectedAccount && promise.signer_account !== connectedAccount) {
    return { status: "signer-mismatch", promise };
  }
  if ((parseIsoMs(promise.valid_until) as number) <= nowMs) {
    return { status: "expired", promise };
  }
  return { status: "live", promise };
}
