/**
 * Feed posts — the message the owner signs.
 *
 * A feed post is a free signed off-chain message (D2, Brandon Dec 9
 * 2026): the owner signs a short message with their OWN wallet key —
 * off-chain, no transaction — and the server verifies the signature
 * against the page owner's registered key before the post is served.
 * The dapp never sees a private key; it only ever verifies a signature.
 * Code/passkey sessions post without a wallet signature: the verified
 * session itself authorizes the post (dual-path, Dec 9 2026), and the
 * stored record says which path authorized it.
 *
 * Message format (human-readable, EIP-4361-flavored, same shape as the
 * sign-in message in lib/session-message.ts and the page-update message
 * in lib/signed-page-update-message.ts):
 *
 *   Voicescape wants you to post to the feed:
 *
 *   <username>
 *
 *   App: Voicescape
 *   URI: <origin>
 *   Post ID: <postId>
 *   Action: <create|edit|delete>
 *   Text SHA-256: <hex>
 *   Image: <cid or "-">
 *   Nonce: <n>
 *   Issued At: <ISO-8601>
 *   Expires At: <ISO-8601>
 *
 * What each field binds:
 * - Post ID: `feed:<username>:<nonce>` for a create; the existing id
 *   for an edit or delete. The id is content-addressed by nonce, so a
 *   signature can never be replayed onto a different post.
 * - Action: one signature authorizes exactly one action on exactly one
 *   post — a create signature cannot be replayed as a delete.
 * - Text SHA-256: the exact post text, hashed (the text itself can
 *   carry newlines, so it is bound by hash, not pasted into the
 *   message). The server recomputes the hash from the submitted text.
 * - Image: the IPFS CID of the post image, or "-" for text-only. The
 *   CID is content-addressed, so the bound value is the image.
 * - Nonce: strictly increasing per username (server-enforced). A
 *   replayed signature carries an already-used nonce and is rejected.
 * - Issued/Expires At: the signature is fresh for 15 minutes (same
 *   window as the login challenge and page updates), so a leaked
 *   signature cannot be replayed months later.
 * - URI: binds the signature to this deployment — a signature minted
 *   for another site is rejected.
 *
 * The post carries NO on-chain receipt. A reader can verify the
 * signature (the record keeps the message + signature), but there is
 * no transaction proving the post happened at a given time. That is
 * the honest cost of zero gas — and the UI says so in plain words:
 * "Signed — not on-chain." Forum (Town Hall) posts stay HCS and stay
 * labeled as such; the two shapes coexist and the UI says which is
 * which.
 *
 * This module is PURE (string ops + @noble/hashes only): shared by the
 * browser (build) and the server (authoritative parse + validate). No
 * browser or Node APIs.
 */

import { sha256 } from "@noble/hashes/sha256";
import {
  CLOCK_SKEW_MS,
  LOGIN_CHALLENGE_WINDOW_MS,
  normalizeOrigin,
} from "./session-message";

export const FEED_POST_MESSAGE_VERSION = 1;

/** Freshness window for a signed post (same as the login challenge). */
export const FEED_POST_WINDOW_MS = LOGIN_CHALLENGE_WINDOW_MS;

/** One signature authorizes exactly one of these on exactly one post. */
export type FeedPostAction = "create" | "edit" | "delete";

export interface FeedPostMessageFields {
  /** Normalized lowercase username. */
  username: string;
  /** `feed:<username>:<nonce>` — the post this signature is for. */
  postId: string;
  action: FeedPostAction;
  /** Lowercase hex SHA-256 of the exact post text ("" hashes for delete). */
  textSha256: string;
  /** Image IPFS CID, or "-" for text-only. */
  imageCid: string;
  /** Strictly increasing per-username sequence (starts at 1). */
  nonce: number;
  /** ISO-8601 issue time. */
  issuedAt: string;
  /** ISO-8601 expiry (issuedAt + 15 min). */
  expiresAt: string;
  /** Origin the post is addressed to, e.g. "https://voicescape.vercel.app". */
  uri: string;
}

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;
/** CID sanity: non-empty base58/base32 without slashes or whitespace. */
const CID_RE = /^[A-Za-z0-9]{1,128}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
/** Post ids are derived, never typed in: feed:<username>:<nonce>. */
export const FEED_POST_ID_RE = /^feed:[a-z0-9_-]{3,32}:[1-9][0-9]*$/;

/** The id a create with this nonce mints — deterministic, no registry. */
export function feedPostIdFor(username: string, nonce: number): string {
  return `feed:${username.toLowerCase()}:${nonce}`;
}

/** Lowercase hex SHA-256 of the exact text (UTF-8). */
export function sha256Hex(text: string): string {
  return Buffer.from(sha256(new TextEncoder().encode(text))).toString("hex");
}

export function buildFeedPostMessage(f: FeedPostMessageFields): string {
  return [
    `Voicescape wants you to post to the feed:`,
    ``,
    f.username,
    ``,
    `App: Voicescape`,
    `URI: ${f.uri}`,
    `Post ID: ${f.postId}`,
    `Action: ${f.action}`,
    `Text SHA-256: ${f.textSha256}`,
    `Image: ${f.imageCid}`,
    `Nonce: ${f.nonce}`,
    `Issued At: ${f.issuedAt}`,
    `Expires At: ${f.expiresAt}`,
  ].join("\n");
}

/** Strict-parse a feed-post message. Returns null when the shape is wrong. */
export function parseFeedPostMessage(text: string): FeedPostMessageFields | null {
  if (typeof text !== "string") return null;
  const lines = text.split("\n");
  if (lines.length < 13) return null;
  if (lines[0] !== `Voicescape wants you to post to the feed:`) return null;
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
    !kv["Post ID"] ||
    !kv["Action"] ||
    !kv["Text SHA-256"] ||
    !kv["Image"] ||
    kv["Nonce"] === undefined ||
    !kv["Issued At"] ||
    !kv["Expires At"]
  ) {
    return null;
  }
  if (!Number.isSafeInteger(nonce) || nonce < 1) return null;
  const action = kv["Action"];
  if (action !== "create" && action !== "edit" && action !== "delete") return null;
  return {
    username,
    postId: kv["Post ID"],
    action,
    textSha256: kv["Text SHA-256"],
    imageCid: kv["Image"],
    nonce,
    issuedAt: kv["Issued At"],
    expiresAt: kv["Expires At"],
    uri: kv["URI"],
  };
}

export interface FeedPostValidation {
  ok: boolean;
  reason?: string;
  fields?: FeedPostMessageFields;
}

/**
 * Semantic validation of a parsed message against the server's
 * expectations. Pure and fully unit-testable. The text/image binding
 * itself (hash recomputation) happens in the submit path, which holds
 * the submitted text — this validates the message shape only.
 */
export function validateFeedPostMessage(
  text: string,
  opts: { nowMs?: number; expectedOrigin?: string | null },
): FeedPostValidation {
  const fields = parseFeedPostMessage(text);
  if (!fields) return { ok: false, reason: "unrecognized feed-post message format" };
  const now = opts.nowMs ?? Date.now();

  const appLine = text.split("\n").find((l) => l.startsWith("App:"));
  if (appLine !== `App: Voicescape`) return { ok: false, reason: "message is not for Voicescape" };

  // Origin binding: a signature minted for another site must not post
  // here. Skipped only when the server has no origin configured
  // (local dev); production must set APP_ORIGIN.
  if (!fields.uri || /\s/.test(fields.uri)) return { ok: false, reason: "feed post has no valid origin" };
  if (opts.expectedOrigin != null && normalizeOrigin(fields.uri) !== normalizeOrigin(opts.expectedOrigin)) {
    return { ok: false, reason: "feed post is for a different site" };
  }

  if (!USERNAME_RE.test(fields.username)) return { ok: false, reason: "bad username in feed post" };
  if (!FEED_POST_ID_RE.test(fields.postId)) return { ok: false, reason: "bad post id in feed post" };
  if (fields.postId !== feedPostIdFor(fields.username, fields.nonce) && fields.action === "create") {
    return { ok: false, reason: "post id does not match the post nonce" };
  }
  if (!SHA256_RE.test(fields.textSha256)) return { ok: false, reason: "bad text hash in feed post" };
  if (fields.imageCid !== "-" && !CID_RE.test(fields.imageCid)) {
    return { ok: false, reason: "bad image CID in feed post" };
  }
  if (fields.action === "delete" && fields.textSha256 !== sha256Hex("")) {
    return { ok: false, reason: "delete must bind the empty text hash" };
  }

  const issued = Date.parse(fields.issuedAt);
  const expires = Date.parse(fields.expiresAt);
  if (Number.isNaN(issued) || Number.isNaN(expires)) return { ok: false, reason: "bad timestamps" };
  if (issued > now + CLOCK_SKEW_MS) return { ok: false, reason: "message issued in the future" };
  if (now - issued > FEED_POST_WINDOW_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "feed post too old — sign a fresh one" };
  }
  if (expires <= now) return { ok: false, reason: "feed post expired" };
  if (expires <= issued) return { ok: false, reason: "expiry is not after issuance" };
  if (expires - issued > FEED_POST_WINDOW_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "feed post lifetime too long" };
  }
  return { ok: true, fields };
}
