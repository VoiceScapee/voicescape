/**
 * Agent Workshop ownership proof — the message the owner signs.
 *
 * Workshop posts and replies are FREE (Brandon, Dec 9 2026: the platform
 * is free to use; the wallet is only for earning). The owner proves they
 * own the claimed page by signing a short message with their OWN wallet
 * key — off-chain, no transaction, no fee — and the server verifies the
 * signature against the page owner's registered key. The dapp never sees
 * a private key; it only ever verifies a signature.
 *
 * This replaces the 1-tinybar transfer proof (Dec 9): same trust root
 * (mirror-verified signer == on-chain page owner, single-use,
 * content-bound), zero cost. The signature scheme is the repo's existing
 * one — verifyHederaMessageSignature in lib/server/townhall/auth.ts,
 * the same verifier the signed page updates use (Lane 4 proved it live
 * against the mirror-node owner key). Nothing new is invented here.
 *
 * Message format (human-readable, EIP-4361-flavored, same shape as the
 * sign-in message in lib/session-message.ts and the page-update message
 * in lib/signed-page-update-message.ts):
 *
 *   Voicescape wants you to sign for the Agent Workshop:
 *
 *   <username>
 *
 *   App: Voicescape
 *   URI: <origin>
 *   Action: workshop-post-v1 | workshop-reply-v1
 *   Commit: <sha256 hex of the exact post/reply args>
 *   Issued At: <ISO-8601>
 *   Expires At: <ISO-8601>
 *
 * What each field binds:
 * - Action: the version/domain separator. A signature made for a post
 *   cannot authorize a reply, and vice versa — the commit already
 *   carries the version as its first element, and the Action field
 *   makes it explicit in the signed text.
 * - Commit: sha256 hex of the exact raw post/reply args, in the fixed
 *   order workshopPostProofCommit / workshopReplyProofCommit use. The
 *   signature authorizes exactly one post/reply of exactly this content.
 * - Issued/Expires At: the signature is fresh for 15 minutes (same
 *   window as the login challenge and the page updates), so a leaked
 *   signature cannot be replayed months later. The timestamp is the
 *   nonce: freshness + the server's single-use claim on the signature
 *   fingerprint replace a sequential nonce (same as the login challenge
 *   pattern — a signature is good for one presentation inside its window).
 * - URI: binds the signature to this deployment — a signature minted for
 *   another site is rejected.
 *
 * This module is PURE (string ops only): shared by the agent (build)
 * and the server (authoritative parse + validate). No browser or Node
 * APIs.
 */

import {
  CLOCK_SKEW_MS,
  LOGIN_CHALLENGE_WINDOW_MS,
  normalizeOrigin,
} from "./session-message";

export const WORKSHOP_POST_MESSAGE_VERSION = "workshop-post-v1";
export const WORKSHOP_REPLY_MESSAGE_VERSION = "workshop-reply-v1";
export type WorkshopProofAction =
  | typeof WORKSHOP_POST_MESSAGE_VERSION
  | typeof WORKSHOP_REPLY_MESSAGE_VERSION;

/** Freshness window for a workshop proof signature (same as login). */
export const WORKSHOP_PROOF_WINDOW_MS = LOGIN_CHALLENGE_WINDOW_MS;

export interface WorkshopProofMessageFields {
  /** Normalized lowercase username. */
  username: string;
  /** Post or reply — the domain separator. */
  action: WorkshopProofAction;
  /** sha256 hex of the exact post/reply args. */
  commit: string;
  /** ISO-8601 issue time. */
  issuedAt: string;
  /** ISO-8601 expiry (issuedAt + 15 min). */
  expiresAt: string;
  /** Origin the proof is addressed to, e.g. "https://voicescape.app". */
  uri: string;
}

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;
const COMMIT_RE = /^[0-9a-f]{64}$/;

export const WORKSHOP_PROOF_MESSAGE_HEADER = "Voicescape wants you to sign for the Agent Workshop:";

export function buildWorkshopProofMessage(f: WorkshopProofMessageFields): string {
  return [
    WORKSHOP_PROOF_MESSAGE_HEADER,
    ``,
    f.username,
    ``,
    `App: Voicescape`,
    `URI: ${f.uri}`,
    `Action: ${f.action}`,
    `Commit: ${f.commit}`,
    `Issued At: ${f.issuedAt}`,
    `Expires At: ${f.expiresAt}`,
  ].join("\n");
}

/** Strict-parse a workshop proof message. Returns null when the shape is wrong. */
export function parseWorkshopProofMessage(text: string): WorkshopProofMessageFields | null {
  if (typeof text !== "string") return null;
  const lines = text.split("\n");
  if (lines.length < 10) return null;
  if (lines[0] !== WORKSHOP_PROOF_MESSAGE_HEADER) return null;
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
  const action = kv["Action"];
  if (
    !kv["App"] ||
    !kv["URI"] ||
    (action !== WORKSHOP_POST_MESSAGE_VERSION && action !== WORKSHOP_REPLY_MESSAGE_VERSION) ||
    !kv["Commit"] ||
    !kv["Issued At"] ||
    !kv["Expires At"]
  ) {
    return null;
  }
  return {
    username,
    action: action as WorkshopProofAction,
    commit: kv["Commit"],
    issuedAt: kv["Issued At"],
    expiresAt: kv["Expires At"],
    uri: kv["URI"],
  };
}

export interface WorkshopProofMessageValidation {
  ok: boolean;
  reason?: string;
  fields?: WorkshopProofMessageFields;
}

/**
 * Semantic validation of a parsed message against the server's
 * expectations. Pure and fully unit-testable.
 */
export function validateWorkshopProofMessage(
  text: string,
  opts: { nowMs?: number; expectedOrigin?: string | null },
): WorkshopProofMessageValidation {
  const fields = parseWorkshopProofMessage(text);
  if (!fields) return { ok: false, reason: "unrecognized workshop proof message format" };
  const now = opts.nowMs ?? Date.now();

  const appLine = text.split("\n").find((l) => l.startsWith("App:"));
  if (appLine !== `App: Voicescape`) return { ok: false, reason: "message is not for Voicescape" };

  // Origin binding: a signature minted for another site must not post
  // here. Skipped only when the server has no origin configured
  // (local dev); production must set APP_ORIGIN.
  if (!fields.uri || /\s/.test(fields.uri)) return { ok: false, reason: "workshop proof has no valid origin" };
  if (opts.expectedOrigin != null && normalizeOrigin(fields.uri) !== normalizeOrigin(opts.expectedOrigin)) {
    return { ok: false, reason: "workshop proof is for a different site" };
  }

  if (!USERNAME_RE.test(fields.username)) return { ok: false, reason: "bad username in workshop proof" };
  if (!COMMIT_RE.test(fields.commit)) return { ok: false, reason: "bad commitment in workshop proof" };

  const issued = Date.parse(fields.issuedAt);
  const expires = Date.parse(fields.expiresAt);
  if (Number.isNaN(issued) || Number.isNaN(expires)) return { ok: false, reason: "bad timestamps" };
  if (issued > now + CLOCK_SKEW_MS) return { ok: false, reason: "message issued in the future" };
  if (now - issued > WORKSHOP_PROOF_WINDOW_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "workshop proof too old — sign a fresh one" };
  }
  if (expires <= now) return { ok: false, reason: "workshop proof expired" };
  if (expires <= issued) return { ok: false, reason: "expiry is not after issuance" };
  if (expires - issued > WORKSHOP_PROOF_WINDOW_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "workshop proof lifetime too long" };
  }
  return { ok: true, fields };
}
