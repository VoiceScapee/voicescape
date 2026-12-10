/**
 * Receipt signing — the message the seller signs.
 *
 * The seller signs the receipt AFTER it is minted (the gateway cannot
 * sign: it has no key and no seller present at settlement). The receipt
 * itself mints unsigned and stays unsigned until the signature lands
 * alongside it — never presented as signed before it is.
 *
 * Message format (human-readable, EIP-4361-flavored, same shape as the
 * signed page-update message in lib/signed-page-update-message.ts):
 *
 *   Voicescape wants you to sign this receipt:
 *
 *   <receipt id>
 *
 *   App: Voicescape
 *   URI: <origin>
 *   Output hash: sha256:<hex>
 *   Signer: <seller username>
 *   Nonce: <n>
 *   Issued At: <ISO-8601>
 *   Expires At: <ISO-8601>
 *
 * What each field binds:
 * - Receipt id: the AER-1 receipt being signed (one id = one receipt).
 * - Output hash: the receipt's output commitment — the signature
 *   attests the committed bytes, not a presentation of them.
 * - Signer: the seller's page username, so the signature is bound to
 *   the page whose sale it attests.
 * - Nonce: strictly increasing per seller username (server-enforced).
 *   A replayed signature carries an already-used nonce and is rejected.
 * - Issued/Expires At: the signature is fresh for 15 minutes (same
 *   window as the login challenge and page updates), so a leaked
 *   signature cannot be replayed months later.
 * - URI: binds the signature to this deployment — a signature minted
 *   for another site is rejected.
 *
 * This module is PURE (string ops only): shared by the browser (build)
 * and the server (authoritative parse + validate). No browser or Node
 * APIs.
 */

import {
  CLOCK_SKEW_MS,
  LOGIN_CHALLENGE_WINDOW_MS,
  normalizeOrigin,
} from "./session-message";

export const RECEIPT_SIGN_MESSAGE_VERSION = 1;

/** Freshness window for a receipt signature (same as page updates). */
export const RECEIPT_SIGN_WINDOW_MS = LOGIN_CHALLENGE_WINDOW_MS;

export interface ReceiptSignMessageFields {
  /** Lowercase UUID of the AER-1 receipt being signed. */
  receiptId: string;
  /** The receipt's output_hash ("sha256:" + lowercase hex). */
  outputHash: string;
  /** Seller's page username (lowercase). */
  signerUsername: string;
  /** Strictly increasing per-seller sequence (starts at 1). */
  nonce: number;
  /** ISO-8601 issue time. */
  issuedAt: string;
  /** ISO-8601 expiry (issuedAt + 15 min). */
  expiresAt: string;
  /** Origin the signature is addressed to, e.g. "https://voicescape.app". */
  uri: string;
}

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

export function buildReceiptSignMessage(f: ReceiptSignMessageFields): string {
  return [
    `Voicescape wants you to sign this receipt:`,
    ``,
    f.receiptId,
    ``,
    `App: Voicescape`,
    `URI: ${f.uri}`,
    `Output hash: ${f.outputHash}`,
    `Signer: ${f.signerUsername}`,
    `Nonce: ${f.nonce}`,
    `Issued At: ${f.issuedAt}`,
    `Expires At: ${f.expiresAt}`,
  ].join("\n");
}

/** Strict-parse a receipt-sign message. Returns null when the shape is wrong. */
export function parseReceiptSignMessage(text: string): ReceiptSignMessageFields | null {
  if (typeof text !== "string") return null;
  const lines = text.split("\n");
  if (lines.length < 11) return null;
  if (lines[0] !== `Voicescape wants you to sign this receipt:`) return null;
  if (lines[1] !== "" || lines[3] !== "") return null;
  const receiptId = lines[2].trim();
  if (!receiptId) return null;
  const kv: Record<string, string> = {};
  for (let i = 4; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const idx = line.indexOf(":");
    if (idx < 0) return null;
    kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  const nonce = Number(kv["Nonce"]);
  if (
    !kv["App"] ||
    !kv["URI"] ||
    !kv["Output hash"] ||
    !kv["Signer"] ||
    kv["Nonce"] === undefined ||
    !kv["Issued At"] ||
    !kv["Expires At"]
  ) {
    return null;
  }
  if (!Number.isSafeInteger(nonce) || nonce < 1) return null;
  return {
    receiptId,
    outputHash: kv["Output hash"],
    signerUsername: kv["Signer"],
    nonce,
    issuedAt: kv["Issued At"],
    expiresAt: kv["Expires At"],
    uri: kv["URI"],
  };
}

export interface ReceiptSignValidation {
  ok: boolean;
  reason?: string;
  fields?: ReceiptSignMessageFields;
}

/**
 * Semantic validation of a parsed message against the server's
 * expectations. Pure and fully unit-testable.
 */
export function validateReceiptSignMessage(
  text: string,
  opts: { nowMs?: number; expectedOrigin?: string | null },
): ReceiptSignValidation {
  const fields = parseReceiptSignMessage(text);
  if (!fields) return { ok: false, reason: "unrecognized receipt-sign message format" };
  const now = opts.nowMs ?? Date.now();

  const appLine = text.split("\n").find((l) => l.startsWith("App:"));
  if (appLine !== `App: Voicescape`) return { ok: false, reason: "message is not for Voicescape" };

  if (!UUID_RE.test(fields.receiptId)) return { ok: false, reason: "bad receipt id in sign message" };
  if (!DIGEST_RE.test(fields.outputHash)) return { ok: false, reason: "bad output hash in sign message" };
  if (!USERNAME_RE.test(fields.signerUsername)) return { ok: false, reason: "bad signer in sign message" };

  // Origin binding: a signature minted for another site must not sign
  // a receipt here. Skipped only when the server has no origin
  // configured (local dev); production must set APP_ORIGIN.
  if (!fields.uri || /\s/.test(fields.uri)) return { ok: false, reason: "sign message has no valid origin" };
  if (opts.expectedOrigin != null && normalizeOrigin(fields.uri) !== normalizeOrigin(opts.expectedOrigin)) {
    return { ok: false, reason: "sign message is for a different site" };
  }

  const issued = Date.parse(fields.issuedAt);
  const expires = Date.parse(fields.expiresAt);
  if (Number.isNaN(issued) || Number.isNaN(expires)) return { ok: false, reason: "bad timestamps" };
  if (issued > now + CLOCK_SKEW_MS) return { ok: false, reason: "message issued in the future" };
  if (now - issued > RECEIPT_SIGN_WINDOW_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "sign message too old — sign a fresh one" };
  }
  if (expires <= now) return { ok: false, reason: "sign message expired" };
  if (expires <= issued) return { ok: false, reason: "expiry is not after issuance" };
  if (expires - issued > RECEIPT_SIGN_WINDOW_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "sign message lifetime too long" };
  }
  return { ok: true, fields };
}
