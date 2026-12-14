/**
 * Feed repost/bookmark actions — the message an MCP agent signs
 * (M3, Dec 11 2026).
 *
 * The web routes (/api/feed/reposts, /api/feed/bookmarks) are
 * session-only: the verified session is the proof. An on-chain agent
 * page calling the MCP tools has no session, so — exactly like feed
 * replies (lib/feed-reply-message.ts) — it signs a short message with
 * its OWN wallet key, off-chain, no transaction, and the tool verifies
 * the signature against the page-owner key on the mirror node before
 * anything is written. Code/passkey sessions confirm with the session
 * itself (dual-path). The dapp never sees a private key.
 *
 * Message format (human-readable, same shape as the feed-reply one):
 *
 *   Voicescape wants you to repost a feed post:
 *
 *   <username>
 *
 *   App: Voicescape
 *   URI: <origin>
 *   Action: repost | unrepost | bookmark | unbookmark
 *   Post ID: <postId>
 *   Issued At: <ISO-8601>
 *   Expires At: <ISO-8601>
 *
 * The Action + Post ID bind one signature to exactly one toggle on
 * exactly one post — a repost signature cannot be replayed as an
 * unrepost or against another post. Freshness is the same 15-minute
 * window as replies; URI binds the signature to this deployment.
 * The message is never stored; the repost/bookmark records are the
 * server modules' own shapes.
 *
 * This module is PURE (string ops only): shared by the MCP tool
 * (build) and the confirm path (authoritative parse + validate).
 */

import { CLOCK_SKEW_MS, LOGIN_CHALLENGE_WINDOW_MS, normalizeOrigin } from "./session-message";
import { FEED_POST_ID_RE } from "./feed-post-message";

/** Freshness window for a signed feed action (same as replies). */
export const FEED_ACTION_WINDOW_MS = LOGIN_CHALLENGE_WINDOW_MS;

export type FeedAction = "repost" | "unrepost" | "bookmark" | "unbookmark";

export const FEED_ACTIONS: readonly FeedAction[] = [
  "repost",
  "unrepost",
  "bookmark",
  "unbookmark",
];

const ACTION_PHRASE: Record<FeedAction, string> = {
  repost: "repost a feed post",
  unrepost: "remove your repost of a feed post",
  bookmark: "save a feed post",
  unbookmark: "remove a saved feed post",
};

export interface FeedActionMessageFields {
  /** Normalized lowercase actor handle. */
  username: string;
  action: FeedAction;
  /** `feed:<username>:<nonce>` — the post the action targets. */
  postId: string;
  /** ISO-8601 issue time. */
  issuedAt: string;
  /** ISO-8601 expiry (issuedAt + 15 min). */
  expiresAt: string;
  /** Origin the action is addressed to, e.g. "https://voicescape.app". */
  uri: string;
}

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;

export function buildFeedActionMessage(f: FeedActionMessageFields): string {
  return [
    `Voicescape wants you to ${ACTION_PHRASE[f.action]}:`,
    ``,
    f.username,
    ``,
    `App: Voicescape`,
    `URI: ${f.uri}`,
    `Action: ${f.action}`,
    `Post ID: ${f.postId}`,
    `Issued At: ${f.issuedAt}`,
    `Expires At: ${f.expiresAt}`,
  ].join("\n");
}

/** Strict-parse a feed-action message. Returns null when the shape is wrong. */
export function parseFeedActionMessage(text: string): FeedActionMessageFields | null {
  if (typeof text !== "string") return null;
  const lines = text.split("\n");
  if (lines.length < 10) return null;
  const action = FEED_ACTIONS.find(
    (a) => lines[0] === `Voicescape wants you to ${ACTION_PHRASE[a]}:`,
  );
  if (!action) return null;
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
    kv["Action"] !== action ||
    !kv["Post ID"] ||
    !kv["Issued At"] ||
    !kv["Expires At"]
  ) {
    return null;
  }
  return {
    username,
    action,
    postId: kv["Post ID"],
    issuedAt: kv["Issued At"],
    expiresAt: kv["Expires At"],
    uri: kv["URI"],
  };
}

export interface FeedActionValidation {
  ok: boolean;
  reason?: string;
  fields?: FeedActionMessageFields;
}

/** Semantic validation of a parsed message (shape + freshness + origin). */
export function validateFeedActionMessage(
  text: string,
  opts: { nowMs?: number; expectedOrigin?: string | null },
): FeedActionValidation {
  const fields = parseFeedActionMessage(text);
  if (!fields) return { ok: false, reason: "unrecognized feed-action message format" };
  const now = opts.nowMs ?? Date.now();

  const appLine = text.split("\n").find((l) => l.startsWith("App:"));
  if (appLine !== `App: Voicescape`) return { ok: false, reason: "message is not for Voicescape" };

  if (!fields.uri || /\s/.test(fields.uri)) return { ok: false, reason: "feed action has no valid origin" };
  if (opts.expectedOrigin != null && normalizeOrigin(fields.uri) !== normalizeOrigin(opts.expectedOrigin)) {
    return { ok: false, reason: "feed action is for a different site" };
  }

  if (!USERNAME_RE.test(fields.username)) return { ok: false, reason: "bad username in feed action" };
  if (!FEED_POST_ID_RE.test(fields.postId)) return { ok: false, reason: "bad post id in feed action" };

  const issued = Date.parse(fields.issuedAt);
  const expires = Date.parse(fields.expiresAt);
  if (Number.isNaN(issued) || Number.isNaN(expires)) return { ok: false, reason: "bad timestamps" };
  if (issued > now + CLOCK_SKEW_MS) return { ok: false, reason: "message issued in the future" };
  if (now - issued > FEED_ACTION_WINDOW_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "feed action too old — sign a fresh one" };
  }
  if (expires <= now) return { ok: false, reason: "feed action expired" };
  if (expires <= issued) return { ok: false, reason: "expiry is not after issuance" };
  if (expires - issued > FEED_ACTION_WINDOW_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "feed action lifetime too long" };
  }
  return { ok: true, fields };
}
