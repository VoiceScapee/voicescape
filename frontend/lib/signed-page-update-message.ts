/**
 * Signed off-chain page updates — the message the owner signs.
 *
 * A published blockpage update used to cost the owner gas (~0.12 HBAR for
 * an on-chain updatePage call). The signed path is free instead: the owner
 * signs a short message with their OWN wallet key — off-chain, no
 * transaction — and the server verifies the signature against the page
 * owner's registered key before serving the new content. The dapp never
 * sees a private key; it only ever verifies a signature.
 *
 * Message format (human-readable, EIP-4361-flavored, same shape as the
 * sign-in message in lib/session-message.ts):
 *
 *   Voicescape wants you to update your page:
 *
 *   <username>
 *
 *   App: Voicescape
 *   URI: <origin>
 *   CID: <cid>
 *   Base CID: <baseCid>
 *   Nonce: <n>
 *   Issued At: <ISO-8601>
 *   Expires At: <ISO-8601>
 *
 * What each field binds:
 * - CID: the new page content (IPFS CID, pinned before signing).
 * - Base CID: the on-chain CID this update builds on. The server only
 *   serves a signed update while its base CID still equals the on-chain
 *   CID — so a later on-chain updatePage silently retires any signed
 *   update built on the old pointer, and no timestamp race can resurrect
 *   stale content.
 * - Nonce: strictly increasing per username (server-enforced). A
 *   replayed signature carries an already-used nonce and is rejected.
 * - Issued/Expires At: the signature is fresh for 15 minutes (same
 *   window as the login challenge), so a leaked signature cannot be
 *   replayed months later.
 * - URI: binds the signature to this deployment — a signature minted for
 *   another site is rejected.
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

export const PAGE_UPDATE_MESSAGE_VERSION = 1;

/** Freshness window for a signed update (same as the login challenge). */
export const PAGE_UPDATE_WINDOW_MS = LOGIN_CHALLENGE_WINDOW_MS;

export interface PageUpdateMessageFields {
  /** Normalized lowercase username. */
  username: string;
  /** New page content CID. */
  cid: string;
  /** On-chain CID the update builds on. */
  baseCid: string;
  /** Strictly increasing per-username sequence (starts at 1). */
  nonce: number;
  /** ISO-8601 issue time. */
  issuedAt: string;
  /** ISO-8601 expiry (issuedAt + 15 min). */
  expiresAt: string;
  /** Origin the update is addressed to, e.g. "https://voicescape.vercel.app". */
  uri: string;
}

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;
/** CID sanity: non-empty base58/base32 without slashes or whitespace. */
const CID_RE = /^[A-Za-z0-9]{1,128}$/;

export function buildPageUpdateMessage(f: PageUpdateMessageFields): string {
  return [
    `Voicescape wants you to update your page:`,
    ``,
    f.username,
    ``,
    `App: Voicescape`,
    `URI: ${f.uri}`,
    `CID: ${f.cid}`,
    `Base CID: ${f.baseCid}`,
    `Nonce: ${f.nonce}`,
    `Issued At: ${f.issuedAt}`,
    `Expires At: ${f.expiresAt}`,
  ].join("\n");
}

/** Strict-parse a page-update message. Returns null when the shape is wrong. */
export function parsePageUpdateMessage(text: string): PageUpdateMessageFields | null {
  if (typeof text !== "string") return null;
  const lines = text.split("\n");
  if (lines.length < 11) return null;
  if (lines[0] !== `Voicescape wants you to update your page:`) return null;
  if (lines[1] !== "" || lines[3] !== "") return null;
  const username = lines[2].trim();
  if (!username) return null;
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
    !kv["CID"] ||
    !kv["Base CID"] ||
    kv["Nonce"] === undefined ||
    !kv["Issued At"] ||
    !kv["Expires At"]
  ) {
    return null;
  }
  if (!Number.isSafeInteger(nonce) || nonce < 1) return null;
  return {
    username,
    cid: kv["CID"],
    baseCid: kv["Base CID"],
    nonce,
    issuedAt: kv["Issued At"],
    expiresAt: kv["Expires At"],
    uri: kv["URI"],
  };
}

export interface PageUpdateValidation {
  ok: boolean;
  reason?: string;
  fields?: PageUpdateMessageFields;
}

/**
 * Semantic validation of a parsed message against the server's
 * expectations. Pure and fully unit-testable.
 */
export function validatePageUpdateMessage(
  text: string,
  opts: { nowMs?: number; expectedOrigin?: string | null },
): PageUpdateValidation {
  const fields = parsePageUpdateMessage(text);
  if (!fields) return { ok: false, reason: "unrecognized page-update message format" };
  const now = opts.nowMs ?? Date.now();

  const appLine = text.split("\n").find((l) => l.startsWith("App:"));
  if (appLine !== `App: Voicescape`) return { ok: false, reason: "message is not for Voicescape" };

  // Origin binding: a signature minted for another site must not update a
  // page here. Skipped only when the server has no origin configured
  // (local dev); production must set APP_ORIGIN.
  if (!fields.uri || /\s/.test(fields.uri)) return { ok: false, reason: "page update has no valid origin" };
  if (opts.expectedOrigin != null && normalizeOrigin(fields.uri) !== normalizeOrigin(opts.expectedOrigin)) {
    return { ok: false, reason: "page update is for a different site" };
  }

  if (!USERNAME_RE.test(fields.username)) return { ok: false, reason: "bad username in page update" };
  if (!CID_RE.test(fields.cid)) return { ok: false, reason: "bad CID in page update" };
  if (!CID_RE.test(fields.baseCid)) return { ok: false, reason: "bad base CID in page update" };
  if (fields.cid === fields.baseCid) return { ok: false, reason: "update CID is the same as the current CID" };

  const issued = Date.parse(fields.issuedAt);
  const expires = Date.parse(fields.expiresAt);
  if (Number.isNaN(issued) || Number.isNaN(expires)) return { ok: false, reason: "bad timestamps" };
  if (issued > now + CLOCK_SKEW_MS) return { ok: false, reason: "message issued in the future" };
  if (now - issued > PAGE_UPDATE_WINDOW_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "page update too old — sign a fresh one" };
  }
  if (expires <= now) return { ok: false, reason: "page update expired" };
  if (expires <= issued) return { ok: false, reason: "expiry is not after issuance" };
  if (expires - issued > PAGE_UPDATE_WINDOW_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "page update lifetime too long" };
  }
  return { ok: true, fields };
}
