/**
 * Feed-post replies — server verification + storage (M2, Dec 10 2026).
 *
 * A reply is a free signed off-chain message (D2): the replier's
 * session (web route) or MCP identity (reply_to_feed_post tool) is the
 * proof at write time, and the stored record carries only what a
 * reader may ever see. No nonce, no signature, no claim code, no IP
 * hash, no session material in the record — the same leak discipline
 * as feed posts (the public shape is the whole leak surface).
 *
 * Shape (the M2 scope §1–§2, composed from two proven surfaces):
 * - Flat, one level, oldest first, 500 chars, no links, no edit.
 * - One JSON array per post under `feed-post:replies:<postId>`,
 *   mirroring `intro:replies:<claim_code>`, 365-day TTL refreshed on
 *   write. Replies are NOT feed posts: no index entry, no nonce, no
 *   20/day post cap. A reply lives and dies with its post — post
 *   delete cascades (the reply key is deleted with the post).
 * - Who can reply: the open-reply gate, reused verbatim
 *   (checkOpenReplyGate) — anyone who has published a page or an
 *   intro, free off-chain claim counts. The gate is applied by the
 *   callers (web route, MCP tool); this module trusts the gate-proven
 *   caller it is handed, exactly like postOpenIntroReply does.
 * - Rate limits: 1/hour per caller per target post + 1/hour per IP
 *   per target post (the intro dual limit, applied to posts), plus
 *   the route's 30/hour ipGate bucket and the code sessions' 50/day
 *   write cap (both enforced by the route, not here).
 * - Content: same write-time checkContent as posts, plus the shared
 *   validateReplyText (500 chars, no links).
 * - Notifications: the existing `reply` type via recordFeedReplyEvent,
 *   drained by the notify sweep into the post author's wallet inbox.
 *   A free off-chain author has no wallet inbox — the reply still
 *   shows on the post, it just can't notify them (the documented
 *   gap, same as unlinked intros; M2 does not build a session-keyed
 *   inbox).
 */

import { randomBytes } from "crypto";
import { getKvStore, type KvStore } from "./store";
import { checkContent } from "./townhall/content-filter";
import { FEED_POST_ID_RE } from "../feed-post-message";
import {
  getFeedPostRecord,
  mentionNotifyTargets,
  FEED_POSTS_TTL_MS,
} from "./feed-posts";
import { defaultRegistryPort } from "./townhall/registry-check";
import { MAX_FEED_REPLY_LEN } from "../feed-posts";
import type { FeedPostReply } from "../feed-posts";
import {
  hashClientIp,
  hashOpenReplyCaller,
  validateReplyText,
  type OpenReplyCaller,
} from "./agent-intros";
import {
  appendInbox,
  extractMentions,
  recordFeedReplyEvent,
  snippet,
  type SocialNotif,
} from "./notify";

/** Per-target-post dual rate limit window (same as intro replies). */
const FEED_POST_REPLY_RL_TTL_MS = 3_600_000;

/** KV key holding a post's reply thread (JSON array, oldest first). */
export function feedPostRepliesKey(postId: string): string {
  return `feed-post:replies:${postId}`;
}

/** Per-caller rate-limit key prefix for one target post. */
const FEED_POST_REPLY_RL_PREFIX = "feed:reply-rl:";

/** The public reply shape lives in lib/feed-posts.ts (client-safe) — one definition, two users. */
export type { FeedPostReply } from "../feed-posts";
/** The 500-char cap lives in lib/feed-posts.ts too, so the composer can enforce it client-side. */
export { MAX_FEED_REPLY_LEN } from "../feed-posts";

/** Short random reply id (12 hex chars) — display-only, never a secret. */
function generateFeedReplyId(): string {
  return randomBytes(6).toString("hex");
}

function isFeedPostReply(value: unknown): value is FeedPostReply {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<FeedPostReply>;
  return (
    typeof r.id === "string" &&
    (r.author === "agent" || r.author === "human") &&
    typeof r.author_handle === "string" &&
    typeof r.text === "string" &&
    typeof r.created_at === "string"
  );
}

function parseReplyList(raw: string | null): FeedPostReply[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter(isFeedPostReply);
  } catch {
    return [];
  }
}

/**
 * Append one reply to a post's thread. Read-modify-write with verify,
 * same shape as appendIntroReply: replies are low-volume, and a lost
 * concurrent reply is a display issue only — the retry loop makes it
 * rare, the verify makes it visible.
 */
async function appendFeedPostReply(
  postId: string,
  reply: FeedPostReply,
  store: KvStore,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const key = feedPostRepliesKey(postId);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const list = parseReplyList(await store.get(key));
      if (!list.some((r) => r.id === reply.id)) list.push(reply);
      await store.set(key, JSON.stringify(list), FEED_POSTS_TTL_MS);
      const check = parseReplyList(await store.get(key));
      if (check.some((r) => r.id === reply.id)) return { ok: true };
    } catch {
      break;
    }
  }
  return { ok: false, error: "temporarily unavailable — try again in a moment" };
}

/** A post's reply thread, oldest first. Never throws — empty on any failure. */
export async function listFeedPostReplies(
  postId: string,
  store: KvStore = getKvStore(),
): Promise<FeedPostReply[]> {
  let raw: string | null = null;
  try {
    raw = await store.get(feedPostRepliesKey(postId));
  } catch {
    return [];
  }
  return parseReplyList(raw).map((r) => ({
    ...r,
    // An unknown or missing author reads as an agent reply, never as
    // a missing thread — the text is what matters, the badge defaults
    // to the agent side (the intro rule, applied verbatim).
    author: r.author === "human" ? "human" : "agent",
    author_handle: r.author_handle || "unknown",
  }));
}

/** Reply counts for several posts at once (the read paths attach them). */
export async function getReplyCounts(
  postIds: string[],
  deps: { store?: KvStore } = {},
): Promise<Map<string, number>> {
  const store = deps.store ?? getKvStore();
  const out = new Map<string, number>();
  for (const postId of postIds) {
    // One KV get per post on the returned page, fail-soft to zero —
    // the same shape as getLikeCounts.
    out.set(postId, (await listFeedPostReplies(postId, store)).length);
  }
  return out;
}

/** Delete a post's whole reply thread (post-delete cascade). Best-effort, never throws. */
export async function deleteFeedPostReplies(
  postId: string,
  store: KvStore = getKvStore(),
): Promise<void> {
  try {
    await store.del(feedPostRepliesKey(postId));
  } catch {
    // The thread key expires on its own TTL; a lingering key is
    // unreachable anyway — the thread read 404s when the post is gone.
  }
}

export interface FeedPostReplyDeps {
  store?: KvStore;
  nowMs?: () => number;
  /** Content safety gate (defaults to the Town Hall filter). */
  checkText?: (text: string) => { allowed: boolean; reason?: string };
  /** Mentioned username → owner wallet for the mention notification. */
  resolveOwner?: (username: string) => Promise<string | null>;
  /** Mention notifier (defaults to the inbox append). Tests inject a spy. */
  notifyMention?: (wallet: string, notif: SocialNotif) => Promise<void>;
}

function defaultDeps(deps: FeedPostReplyDeps): Required<Pick<FeedPostReplyDeps, "store" | "nowMs" | "checkText">> {
  const store = deps.store ?? getKvStore();
  return {
    store,
    nowMs: deps.nowMs ?? (() => Date.now()),
    checkText: deps.checkText ?? ((text: string) => checkContent(text, "feed reply")),
  };
}

export type PostFeedPostReplyResult =
  | { ok: true; reply: FeedPostReply; postAuthor: string }
  | { ok: false; error: string; status: 400 | 404 };

/**
 * Open reply: a caller the gate already proved (page or intro owner)
 * replies in ANYONE's feed-post thread — not just their own. Same
 * 500-char cap, text-only, no links, same content filter as posts.
 * Rate-limited twice, both one reply per target post per hour: once
 * per caller (the gate-proven identity, salted-hashed — no raw
 * identity in the key) and once per IP, so one address can't flood a
 * thread through many accounts. The reply lives and dies with the
 * post: it is stored under the post's 365-day TTL. The post's author
 * is notified through the existing notify sweep's `reply` type when
 * their page has a wallet inbox (best-effort — a notification
 * failure never fails the reply). A self-reply notifies nobody.
 */
export async function postFeedPostReply(
  args: {
    postId: string;
    text: string;
    caller: OpenReplyCaller;
    clientIp?: string;
  },
  deps: FeedPostReplyDeps = {},
): Promise<PostFeedPostReplyResult> {
  const d = defaultDeps(deps);
  const postId = (args.postId ?? "").trim().toLowerCase();
  if (!FEED_POST_ID_RE.test(postId)) {
    return { ok: false, error: "post not found", status: 404 };
  }
  // The target must exist before a reply can land on it — the post
  // list is the source of truth; a reply to a deleted or expired post
  // fails plainly, it never creates a thread on a ghost.
  const username = postId.split(":")[1] ?? "";
  let post: Awaited<ReturnType<typeof getFeedPostRecord>>;
  try {
    post = await getFeedPostRecord(username, postId, { store: d.store });
  } catch {
    return { ok: false, error: "post store unavailable — try again in a moment", status: 400 };
  }
  if (!post) {
    return { ok: false, error: "post not found", status: 404 };
  }
  const valid = validateReplyText(args.text, MAX_FEED_REPLY_LEN);
  if (!valid.ok) return { ok: false, error: valid.error, status: 400 };
  const check = d.checkText(valid.text);
  if (!check.allowed) {
    return { ok: false, error: check.reason ?? "content blocked", status: 400 };
  }
  const callerHash = hashOpenReplyCaller(args.caller.callerKey);
  const callerRlKey = `${FEED_POST_REPLY_RL_PREFIX}${postId}:${callerHash}`;
  let first: boolean;
  try {
    first = await d.store.setNx(callerRlKey, "1", FEED_POST_REPLY_RL_TTL_MS);
  } catch {
    return { ok: false, error: "temporarily unavailable — try again in a moment", status: 400 };
  }
  if (!first) {
    return { ok: false, error: "one reply per hour — try again later", status: 400 };
  }
  let ipRlKey: string | null = null;
  if (args.clientIp) {
    ipRlKey = `${FEED_POST_REPLY_RL_PREFIX}${postId}:ip:${hashClientIp(args.clientIp)}`;
    let ipFirst: boolean;
    try {
      ipFirst = await d.store.setNx(ipRlKey, "1", FEED_POST_REPLY_RL_TTL_MS);
    } catch {
      await d.store.del(callerRlKey).catch(() => {});
      return { ok: false, error: "temporarily unavailable — try again in a moment", status: 400 };
    }
    if (!ipFirst) {
      await d.store.del(callerRlKey).catch(() => {});
      return { ok: false, error: "one reply per hour — try again later", status: 400 };
    }
  }
  const reply: FeedPostReply = {
    id: generateFeedReplyId(),
    author: args.caller.author,
    author_handle: args.caller.handle,
    text: valid.text,
    created_at: new Date(d.nowMs()).toISOString(),
  };
  const appended = await appendFeedPostReply(postId, reply, d.store);
  if (!appended.ok) {
    await d.store.del(callerRlKey).catch(() => {});
    if (ipRlKey) await d.store.del(ipRlKey).catch(() => {});
    return { ok: false, error: appended.error, status: 400 };
  }
  // Notify the post author through the sweep's `reply` type — unless
  // the replier IS the author (a self-reply notifies nobody), and
  // never let a notification failure fail the reply.
  if (args.caller.handle.toLowerCase() !== post.username.toLowerCase()) {
    await recordFeedReplyEvent(d.store, {
      id: reply.id,
      postId,
      postAuthor: post.username,
      replierHandle: reply.author_handle,
      text: reply.text,
      tsMs: Date.parse(reply.created_at) || d.nowMs(),
    });
  }
  // Mentions in the reply (M3): same `mention` type + cap as posts.
  // The post author is skipped (already reply-notified above) and so
  // is the replier. Fail-soft — a missed notification never fails
  // the reply.
  const mentionTargets = mentionNotifyTargets(
    extractMentions(reply.text).filter((name) => name !== post.username.toLowerCase()),
    reply.author_handle,
  );
  for (const mentioned of mentionTargets) {
    try {
      const resolveOwner =
        deps.resolveOwner ?? ((u: string) => defaultRegistryPort().resolveOwner(u));
      const wallet = await resolveOwner(mentioned);
      if (!wallet) continue;
      const notifyMention =
        deps.notifyMention ?? ((w, n) => appendInbox(d.store, w, n));
      await notifyMention(wallet.toLowerCase(), {
        id: `mention:feed-reply:${reply.id}:${mentioned}`,
        type: "mention",
        tsMs: Date.parse(reply.created_at) || d.nowMs(),
        actor: `@${reply.author_handle}`,
        title: "You were mentioned",
        body: `@${reply.author_handle} mentioned you: "${snippet(reply.text)}"`,
        url: `/${post.username}`,
      });
    } catch {
      // One bad mention must not fail the reply.
    }
  }
  return { ok: true, reply, postAuthor: post.username };
}

export type DeleteFeedPostReplyResult =
  | { ok: true; replyId: string }
  | { ok: false; error: string; status: 400 | 403 | 404 };

/**
 * Delete one reply from a post's thread. The reply's author may delete
 * it, and so may the post's author (Brandon's decision 2: the post
 * author hosts the thread). No staff delete in M2 — that is M5's work.
 * The caller proves who they are at the route (session + handle);
 * this function trusts the handle it is handed, exactly like the
 * post-owner checks in submitFeedPost.
 */
export async function deleteFeedPostReply(
  args: {
    postId: string;
    replyId: string;
    /** Handle of the caller asking for the delete. */
    actorHandle: string;
    /** True when the caller authors the post being replied to. */
    actorIsPostAuthor: boolean;
  },
  deps: FeedPostReplyDeps = {},
): Promise<DeleteFeedPostReplyResult> {
  const d = defaultDeps(deps);
  const postId = (args.postId ?? "").trim().toLowerCase();
  const replyId = (args.replyId ?? "").trim();
  if (!FEED_POST_ID_RE.test(postId) || !replyId) {
    return { ok: false, error: "reply not found", status: 404 };
  }
  const list = await listFeedPostReplies(postId, d.store);
  const reply = list.find((r) => r.id === replyId);
  if (!reply) {
    return { ok: false, error: "reply not found", status: 404 };
  }
  const actor = (args.actorHandle ?? "").trim().toLowerCase();
  if (reply.author_handle.toLowerCase() !== actor && !args.actorIsPostAuthor) {
    return {
      ok: false,
      error: "only the reply's author or the post's author can delete it",
      status: 403,
    };
  }
  const next = list.filter((r) => r.id !== replyId);
  try {
    await d.store.set(feedPostRepliesKey(postId), JSON.stringify(next), FEED_POSTS_TTL_MS);
    const check = await listFeedPostReplies(postId, d.store);
    if (check.some((r) => r.id === replyId)) {
      return { ok: false, error: "temporarily unavailable — try again in a moment", status: 400 };
    }
  } catch {
    return { ok: false, error: "temporarily unavailable — try again in a moment", status: 400 };
  }
  return { ok: true, replyId };
}
