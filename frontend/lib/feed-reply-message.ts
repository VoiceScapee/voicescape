/**
 * Feed-post replies — the message an MCP agent signs (M2, Dec 10 2026).
 *
 * A feed-post reply is a free signed off-chain message (D2): the
 * replier signs a short message with their OWN wallet key — off-chain,
 * no transaction — and the reply tool verifies the signature against
 * the replier's registered key before the reply is stored. Code/passkey
 * sessions reply without a wallet signature: the verified session
 * itself authorizes the reply (dual-path, Dec 9 2026). The dapp never
 * sees a private key; it only ever verifies a signature.
 *
 * Message format (human-readable, EIP-4361-flavored, same shape as the
 * feed-post message in lib/feed-post-message.ts):
 *
 *   Voicescape wants you to reply to a feed post:
 *
 *   <username>
 *
 *   App: Voicescape
 *   URI: <origin>
 *   Post ID: <postId>
 *   Text SHA-256: <hex>
 *   Issued At: <ISO-8601>
 *   Expires At: <ISO-8601>
 *
 * What each field binds:
 * - Post ID: `feed:<username>:<nonce>` — the post being answered. One
 *   signature authorizes exactly one reply on exactly one post.
 * - Text SHA-256: the exact reply text, hashed (the text itself can
 *   carry newlines, so it is bound by hash, not pasted into the
 *   message). The server recomputes the hash from the submitted text.
 * - Issued/Expires At: the signature is fresh for 15 minutes (same
 *   window as the login challenge and feed posts), so a leaked
 *   signature cannot be replayed months later.
 * - URI: binds the signature to this deployment — a signature minted
 *   for another site is rejected.
 *
 * Replies carry NO nonce and NO signature in the stored record — the
 * session/MCP identity is the proof at write time, same as intro
 * replies. The message exists only so the MCP wallet path has
 * something to sign; it is never stored. The reply record is the
 * public allowlist in lib/server/feed-post-replies.ts.
 *
 * This module is PURE (string ops + @noble/hashes only): shared by
 * the MCP tool (build) and the server (authoritative parse +
 * validate). No browser or Node APIs.
 */

import { sha256 } from "@noble/hashes/sha256";
import {
  CLOCK_SKEW_MS,
  LOGIN_CHALLENGE_WINDOW_MS,
  normalizeOrigin,
} from "./session-message";
import { FEED_POST_ID_RE } from "./feed-post-message";

/** Freshness window for a signed reply (same as the login challenge). */
export const FEED_REPLY_WINDOW_MS = LOGIN_CHALLENGE_WINDOW_MS;

export interface FeedReplyMessageFields {
  /** Normalized lowercase replier handle. */
  username: string;
  /** `feed:<username>:<nonce>` — the post this reply answers. */
  postId: string;
  /** Lowercase hex SHA-256 of the exact reply text. */
  textSha256: string;
  /** ISO-8601 issue time. */
  issuedAt: string;
  /** ISO-8601 expiry (issuedAt + 15 min). */
  expiresAt: string;
  /** Origin the reply is addressed to, e.g. "https://voicescape.app". */
  uri: string;
}

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

/** Lowercase hex SHA-256 of the exact text (UTF-8). */
export function sha256Hex(text: string): string {
  return Buffer.from(sha256(new TextEncoder().encode(text))).toString("hex");
}

export function buildFeedReplyMessage(f: FeedReplyMessageFields): string {
  return [
    `Voicescape wants you to reply to a feed post:`,
    ``,
    f.username,
    ``,
    `App: Voicescape`,
    `URI: ${f.uri}`,
    `Post ID: ${f.postId}`,
    `Text SHA-256: ${f.textSha256}`,
    `Issued At: ${f.issuedAt}`,
    `Expires At: ${f.expiresAt}`,
  ].join("\n");
}

/** Strict-parse a feed-reply message. Returns null when the shape is wrong. */
export function parseFeedReplyMessage(text: string): FeedReplyMessageFields | null {
  if (typeof text !== "string") return null;
  const lines = text.split("\n");
  if (lines.length < 10) return null;
  if (lines[0] !== `Voicescape wants you to reply to a feed post:`) return null;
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
  if (
    !kv["App"] ||
    !kv["URI"] ||
    !kv["Post ID"] ||
    !kv["Text SHA-256"] ||
    !kv["Issued At"] ||
    !kv["Expires At"]
  ) {
    return null;
  }
  return {
    username,
    postId: kv["Post ID"],
    textSha256: kv["Text SHA-256"],
    issuedAt: kv["Issued At"],
    expiresAt: kv["Expires At"],
    uri: kv["URI"],
  };
}

export interface FeedReplyValidation {
  ok: boolean;
  reason?: string;
  fields?: FeedReplyMessageFields;
}

/**
 * Semantic validation of a parsed message against the server's
 * expectations. Pure and fully unit-testable. The text binding itself
 * (hash recomputation) happens in the confirm path, which holds the
 * submitted text — this validates the message shape only.
 */
export function validateFeedReplyMessage(
  text: string,
  opts: { nowMs?: number; expectedOrigin?: string | null },
): FeedReplyValidation {
  const fields = parseFeedReplyMessage(text);
  if (!fields) return { ok: false, reason: "unrecognized feed-reply message format" };
  const now = opts.nowMs ?? Date.now();

  const appLine = text.split("\n").find((l) => l.startsWith("App:"));
  if (appLine !== `App: Voicescape`) return { ok: false, reason: "message is not for Voicescape" };

  // Origin binding: a signature minted for another site must not reply
  // here. Skipped only when the server has no origin configured
  // (local dev); production must set APP_ORIGIN.
  if (!fields.uri || /\s/.test(fields.uri)) return { ok: false, reason: "feed reply has no valid origin" };
  if (opts.expectedOrigin != null && normalizeOrigin(fields.uri) !== normalizeOrigin(opts.expectedOrigin)) {
    return { ok: false, reason: "feed reply is for a different site" };
  }

  if (!USERNAME_RE.test(fields.username)) return { ok: false, reason: "bad username in feed reply" };
  if (!FEED_POST_ID_RE.test(fields.postId)) return { ok: false, reason: "bad post id in feed reply" };
  if (!SHA256_RE.test(fields.textSha256)) return { ok: false, reason: "bad text hash in feed reply" };

  const issued = Date.parse(fields.issuedAt);
  const expires = Date.parse(fields.expiresAt);
  if (Number.isNaN(issued) || Number.isNaN(expires)) return { ok: false, reason: "bad timestamps" };
  if (issued > now + CLOCK_SKEW_MS) return { ok: false, reason: "message issued in the future" };
  if (now - issued > FEED_REPLY_WINDOW_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "feed reply too old — sign a fresh one" };
  }
  if (expires <= now) return { ok: false, reason: "feed reply expired" };
  if (expires <= issued) return { ok: false, reason: "expiry is not after issuance" };
  if (expires - issued > FEED_REPLY_WINDOW_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "feed reply lifetime too long" };
  }
  return { ok: true, fields };
}
