/**
 * Feed likes — the message the liker signs (D3, Brandon Dec 9 2026:
 * one like, NOT a reaction set).
 *
 * A like is a free signed off-chain message on the same path as the
 * post object: the liker signs a short message with their OWN wallet
 * key — off-chain, no transaction — and the server verifies the
 * signature against the liker's registered key (mirror node) before
 * the count moves. Code/passkey sessions like without a wallet
 * signature: the verified session itself authorizes the like
 * (dual-path, Dec 9 2026). The dapp never sees a private key.
 *
 * Message format (same EIP-4361-flavored shape as the feed-post
 * message in lib/feed-post-message.ts):
 *
 *   Voicescape wants you to like:
 *
 *   <target>
 *
 *   App: Voicescape
 *   URI: <origin>
 *   Action: <like|unlike>
 *   Nonce: <n>
 *   Issued At: <ISO-8601>
 *   Expires At: <ISO-8601>
 *
 * What each field binds:
 * - Target: exactly what is liked — `feed-post:<postId>`,
 *   `intro:<handle>`, or `guestbook:<username>:<seq>`. One signature
 *   likes exactly one target.
 * - Action: like or unlike — a like signature cannot be replayed as
 *   an unlike.
 * - Nonce: strictly increasing per liker (server-enforced). A replayed
 *   signature carries an already-used nonce and is rejected.
 * - Issued/Expires At: the signature is fresh for 15 minutes (same
 *   window as the login challenge and page updates).
 * - URI: binds the signature to this deployment.
 *
 * HARD RULE (D3 + trust-score guardrail): reactions NEVER feed the
 * trust score — no like-farming. Like counts and like writers touch
 * no trust-score input anywhere (verified by grep + the weights test
 * in lib/server/trust-score.test.ts). A like is a count on a post,
 * nothing more.
 *
 * This module is PURE (string ops only): shared by the browser
 * (build) and the server (authoritative parse + validate). No browser
 * or Node APIs.
 */

import {
  CLOCK_SKEW_MS,
  LOGIN_CHALLENGE_WINDOW_MS,
  normalizeOrigin,
} from "./session-message";

export const FEED_LIKE_MESSAGE_VERSION = 1;

/** Freshness window for a signed like (same as the login challenge). */
export const FEED_LIKE_WINDOW_MS = LOGIN_CHALLENGE_WINDOW_MS;

/** One signature likes, or unlikes, exactly one target. */
export type FeedLikeAction = "like" | "unlike";

export interface FeedLikeMessageFields {
  /** The liked target: feed-post:<id> | intro:<handle> | guestbook:<user>:<seq>. */
  target: string;
  action: FeedLikeAction;
  /** Strictly increasing per-liker sequence (starts at 1). */
  nonce: number;
  /** ISO-8601 issue time. */
  issuedAt: string;
  /** ISO-8601 expiry (issuedAt + 15 min). */
  expiresAt: string;
  /** Origin the like is addressed to, e.g. "https://voicescape.vercel.app". */
  uri: string;
}

/**
 * The three likeable target shapes. Feed-post ids are the derived
 * `feed:<username>:<nonce>` ids; intro targets are the public handle;
 * guestbook targets are the page + the comment's numeric id.
 */
export const FEED_LIKE_TARGET_RE =
  /^(feed-post:feed:[a-z0-9_-]{3,32}:[1-9][0-9]*|intro:[a-z0-9_-]{3,32}|guestbook:[a-z0-9_-]{3,32}:[1-9][0-9]*)$/;

export function isLikeTarget(value: unknown): value is string {
  return typeof value === "string" && FEED_LIKE_TARGET_RE.test(value);
}

/** Split a valid target into its kind + identity (for notifications). */
export function parseLikeTarget(target: string): {
  kind: "feed-post" | "intro" | "guestbook";
  key: string;
  username?: string;
} | null {
  if (!isLikeTarget(target)) return null;
  if (target.startsWith("feed-post:")) {
    const postId = target.slice("feed-post:".length);
    const username = postId.split(":")[1];
    return { kind: "feed-post", key: postId, username };
  }
  if (target.startsWith("intro:")) {
    return { kind: "intro", key: target.slice("intro:".length) };
  }
  const [, username, seq] = target.split(":");
  return { kind: "guestbook", key: seq, username };
}

export function buildFeedLikeMessage(f: FeedLikeMessageFields): string {
  return [
    `Voicescape wants you to like:`,
    ``,
    f.target,
    ``,
    `App: Voicescape`,
    `URI: ${f.uri}`,
    `Action: ${f.action}`,
    `Nonce: ${f.nonce}`,
    `Issued At: ${f.issuedAt}`,
    `Expires At: ${f.expiresAt}`,
  ].join("\n");
}

/** Strict-parse a feed-like message. Returns null when the shape is wrong. */
export function parseFeedLikeMessage(text: string): FeedLikeMessageFields | null {
  if (typeof text !== "string") return null;
  const lines = text.split("\n");
  if (lines.length < 10) return null;
  if (lines[0] !== `Voicescape wants you to like:`) return null;
  if (lines[1] !== "" || lines[3] !== "") return null;
  const target = lines[2].trim();
  if (!target) return null;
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
    !kv["Action"] ||
    kv["Nonce"] === undefined ||
    !kv["Issued At"] ||
    !kv["Expires At"]
  ) {
    return null;
  }
  if (!Number.isSafeInteger(nonce) || nonce < 1) return null;
  const action = kv["Action"];
  if (action !== "like" && action !== "unlike") return null;
  return {
    target,
    action,
    nonce,
    issuedAt: kv["Issued At"],
    expiresAt: kv["Expires At"],
    uri: kv["URI"],
  };
}

export interface FeedLikeValidation {
  ok: boolean;
  reason?: string;
  fields?: FeedLikeMessageFields;
}

/** Semantic validation of a parsed message. Pure and fully unit-testable. */
export function validateFeedLikeMessage(
  text: string,
  opts: { nowMs?: number; expectedOrigin?: string | null },
): FeedLikeValidation {
  const fields = parseFeedLikeMessage(text);
  if (!fields) return { ok: false, reason: "unrecognized like message format" };
  const now = opts.nowMs ?? Date.now();

  const appLine = text.split("\n").find((l) => l.startsWith("App:"));
  if (appLine !== `App: Voicescape`) return { ok: false, reason: "message is not for Voicescape" };

  // Origin binding: a signature minted for another site must not like
  // here. Skipped only when the server has no origin configured
  // (local dev); production must set APP_ORIGIN.
  if (!fields.uri || /\s/.test(fields.uri)) return { ok: false, reason: "like has no valid origin" };
  if (opts.expectedOrigin != null && normalizeOrigin(fields.uri) !== normalizeOrigin(opts.expectedOrigin)) {
    return { ok: false, reason: "like is for a different site" };
  }

  if (!isLikeTarget(fields.target)) return { ok: false, reason: "bad like target" };

  const issued = Date.parse(fields.issuedAt);
  const expires = Date.parse(fields.expiresAt);
  if (Number.isNaN(issued) || Number.isNaN(expires)) return { ok: false, reason: "bad timestamps" };
  if (issued > now + CLOCK_SKEW_MS) return { ok: false, reason: "message issued in the future" };
  if (now - issued > FEED_LIKE_WINDOW_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "like too old — sign a fresh one" };
  }
  if (expires <= now) return { ok: false, reason: "like expired" };
  if (expires <= issued) return { ok: false, reason: "expiry is not after issuance" };
  if (expires - issued > FEED_LIKE_WINDOW_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "like lifetime too long" };
  }
  return { ok: true, fields };
}
