/**
 * Feed reposts — server storage + read-path enrichment (M3, Dec 11 2026).
 *
 * A repost is a feed-post record variant, not a copy: kind "repost",
 * text "", repostOf "<author>:<postId>", stored in the reposter's own
 * `feed-posts:<username>` list + the global index — feed ordering,
 * caps, TTL, and delete are inherited from feed posts. The original's
 * text is never copied; reads nest the original's allowlisted
 * projection, and a deleted original renders an honest tombstone
 * (original: null), never stale text.
 *
 * Dedupe mirrors likes: `feed-repost:<targetPostId>` holds an array of
 * reposter identity keys (wallet address lowercase, or `code:<handle>`
 * — the likerKeyFor pattern). Count = array length; identities are
 * never served. A second repost is an idempotent no-op returning the
 * existing record (no quota burn, no second notification). Un-repost
 * deletes the record, its index ref, and the dedupe entry.
 *
 * Who may repost: the open-reply gate (published page/intro first) is
 * the ROUTE's job, exactly like replies — this module trusts the
 * gate-proven caller it is handed. Reposting a repost is rejected
 * (400): repost the original instead, so nesting stays depth 1.
 *
 * Rate: quota bucket `repost_feed`, 20/day per username (mirrors
 * reply_feed), fail-closed. Notification: new `repost` type to the
 * original author's wallet inbox, exactly-once by stable id,
 * fail-soft, self-repost notifies nobody. A free off-chain original
 * author has no wallet inbox until M6 — same named gap as replies.
 * Reposts never feed the trust score.
 */

import { getKvStore, type KvStore } from "./store";
import { appendInbox, type SocialNotif } from "./notify";
import { defaultRegistryPort } from "./townhall/registry-check";
import { createQuotaStore } from "./quota";
import { FEED_POST_ID_RE, feedPostIdFor } from "../feed-post-message";
import type { PublicFeedPost } from "../feed-posts";
import {
  addFeedPostIndexRef,
  getFeedPostRecord,
  getNextFeedPostNonce,
  listFeedPostRecords,
  removeFeedPostIndexRef,
  resolveMentionLinks,
  toPublicFeedPost,
  writeFeedPostList,
  writeFeedPostNonce,
  FEED_POSTS_TTL_MS,
  type FeedPostRecord,
} from "./feed-posts";
import { getLikeCounts } from "./feed-likes";
import { getReplyCounts } from "./feed-post-replies";

/** How long a target's reposter list lives (refreshed on every write). */
export const FEED_REPOSTS_TTL_MS = FEED_POSTS_TTL_MS;
/** Reposts per username per UTC day — mirrors reply_feed's 20. */
export const REPOST_DAILY_LIMIT = 20;

/** KV key holding a target post's reposter identity list. */
export function feedRepostKey(targetPostId: string): string {
  return `feed-repost:${targetPostId}`;
}

/** Parse a repostOf ref "<author>:<postId>" (author has no colon). */
export function parseRepostOf(
  repostOf: string | null | undefined,
): { author: string; postId: string } | null {
  if (!repostOf) return null;
  const i = repostOf.indexOf(":");
  if (i <= 0) return null;
  const author = repostOf.slice(0, i);
  const postId = repostOf.slice(i + 1);
  if (!/^[a-z0-9_-]{3,32}$/.test(author) || !FEED_POST_ID_RE.test(postId)) return null;
  return { author, postId };
}

function parseIdentityList(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === "string");
  } catch {
    return [];
  }
}

export interface FeedRepostDeps {
  store?: KvStore;
  nowMs?: () => number;
  /** Original author username → owner wallet for the notification. */
  resolveOwner?: (username: string) => Promise<string | null>;
  /** Repost notifier (defaults to the inbox append). Tests inject a spy. */
  notify?: (wallet: string, notif: SocialNotif) => Promise<void>;
  /** Mention-link resolution override (tests avoid the Registry read). */
  mentionLinks?: (mentions: string[]) => Promise<string[]>;
}

function defaultStore(deps: FeedRepostDeps): KvStore {
  return deps.store ?? getKvStore();
}

/** Repost count + whether this viewer reposted it (identities never leave). */
export async function getRepostState(
  targetPostId: string,
  viewerIdentityKey: string | null,
  deps: FeedRepostDeps = {},
): Promise<{ target: string; count: number; viewerReposted: boolean }> {
  const store = defaultStore(deps);
  let keys: string[] = [];
  try {
    keys = parseIdentityList(await store.get(feedRepostKey(targetPostId)));
  } catch {
    keys = [];
  }
  return {
    target: targetPostId,
    count: keys.length,
    viewerReposted: viewerIdentityKey !== null && keys.includes(viewerIdentityKey),
  };
}

/** Repost states for several targets at once (read-path attach). */
export async function getRepostStates(
  targetPostIds: string[],
  viewerIdentityKey: string | null,
  deps: FeedRepostDeps = {},
): Promise<Map<string, { count: number; viewerReposted: boolean }>> {
  const out = new Map<string, { count: number; viewerReposted: boolean }>();
  for (const target of [...new Set(targetPostIds)]) {
    const s = await getRepostState(target, viewerIdentityKey, deps);
    out.set(target, { count: s.count, viewerReposted: s.viewerReposted });
  }
  return out;
}

/** The gate-proven caller the route hands in. */
export interface RepostCaller {
  /** Page handle the repost record is stored under. */
  username: string;
  /** Dedupe identity: wallet address lowercase, or `code:<handle>`. */
  identityKey: string;
  authMethod: "wallet" | "code" | "passkey";
}

export type CreateRepostResult =
  | {
      ok: true;
      record: FeedPostRecord;
      publicPost: PublicFeedPost;
      repostCount: number;
      /** True when the caller had already reposted (no quota/notify). */
      idempotent: boolean;
    }
  | { ok: false; error: string; code: string; status: number };

export type UnrepostResult =
  | { ok: true; repostCount: number; removed: boolean }
  | { ok: false; error: string; code: string; status: number };

function validTarget(author: string, postId: string): boolean {
  return (
    /^[a-z0-9_-]{3,32}$/.test(author) &&
    FEED_POST_ID_RE.test(postId) &&
    postId.startsWith(`feed:${author}:`)
  );
}

/**
 * Create the caller's repost of a target post. Idempotent: a caller
 * who already reposted gets the existing record back. The dedupe
 * check runs BEFORE the quota, so retries never burn the daily
 * budget. A dedupe entry whose record was deleted through the plain
 * post-delete path self-heals: the record is recreated and the
 * existing dedupe entry is kept (never duplicated).
 */
export async function createRepost(
  args: { caller: RepostCaller; targetAuthor: string; targetId: string },
  deps: FeedRepostDeps = {},
): Promise<CreateRepostResult> {
  const store = defaultStore(deps);
  const nowMs = (deps.nowMs ?? (() => Date.now()))();
  const username = args.caller.username.trim().toLowerCase();
  const identityKey = args.caller.identityKey.trim().toLowerCase();
  const targetAuthor = args.targetAuthor.trim().toLowerCase();
  const targetId = args.targetId.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username) || !identityKey) {
    return { ok: false, error: "sign in with a published page first", code: "bad-caller", status: 403 };
  }
  if (!validTarget(targetAuthor, targetId)) {
    return { ok: false, error: "bad repost target", code: "bad-target", status: 400 };
  }
  const repostOf = `${targetAuthor}:${targetId}`;

  try {
    // Target must exist and be an original post.
    const target = await getFeedPostRecord(targetAuthor, targetId, { store });
    if (!target) {
      return { ok: false, error: "post not found — it may have been deleted", code: "not-found", status: 404 };
    }
    if (target.kind === "repost") {
      return {
        ok: false,
        error: "that's already a repost — repost the original post instead",
        code: "repost-of-repost",
        status: 400,
      };
    }

    // Idempotent second repost: the record in the caller's own list
    // is the proof. Repair the dedupe entry if a past write lost it.
    const callerRecords = await listFeedPostRecords(username, { store });
    const existing = callerRecords.find(
      (r) => r.kind === "repost" && r.repostOf === repostOf,
    );
    const dedupe = parseIdentityList(await store.get(feedRepostKey(targetId)));
    if (existing) {
      if (!dedupe.includes(identityKey)) {
        dedupe.push(identityKey);
        await store.set(feedRepostKey(targetId), JSON.stringify(dedupe), FEED_REPOSTS_TTL_MS);
      }
      const [publicPost] = await enrichPublicPosts([toPublicFeedPost(existing)], identityKey, deps);
      return {
        ok: true,
        record: existing,
        publicPost,
        repostCount: dedupe.length,
        idempotent: true,
      };
    }

    // Quota (after the idempotent check; fail-closed on store error).
    const quota = await createQuotaStore(store).consume(
      "repost_feed",
      username,
      REPOST_DAILY_LIMIT,
      new Date(nowMs),
    );
    if (!quota.allowed) {
      return {
        ok: false,
        error: `daily repost limit reached (${REPOST_DAILY_LIMIT}/day) — back tomorrow`,
        code: "rate-limited",
        status: 429,
      };
    }

    const nonce = await getNextFeedPostNonce(username, { store });
    const record: FeedPostRecord = {
      id: feedPostIdFor(username, nonce),
      username,
      text: "",
      imageCid: null,
      hashtags: [],
      mentions: [],
      nonce,
      createdAtMs: nowMs,
      editedAtMs: null,
      authMethod: args.caller.authMethod,
      signerAccountId: null,
      message: null,
      signature: null,
      source: "signed",
      kind: "repost",
      repostOf,
    };
    // Index first, same ordering rule as submitFeedPost: a dangling
    // ref is skipped by readers; an unindexed record is invisible.
    await addFeedPostIndexRef(store, { username, postId: record.id, createdAtMs: nowMs });
    await writeFeedPostList(store, username, [record, ...callerRecords]);
    await writeFeedPostNonce(store, username, nonce);
    if (!dedupe.includes(identityKey)) dedupe.push(identityKey);
    await store.set(feedRepostKey(targetId), JSON.stringify(dedupe), FEED_REPOSTS_TTL_MS);

    // Notify the original author (fail-soft, exactly-once by id,
    // self-repost notifies nobody).
    if (username !== targetAuthor) {
      try {
        const resolveOwner =
          deps.resolveOwner ??
          ((u: string) => defaultRegistryPort().resolveOwner(u));
        const wallet = await resolveOwner(targetAuthor);
        if (wallet) {
          const notify = deps.notify ?? ((w, n) => appendInbox(store, w, n));
          await notify(wallet.toLowerCase(), {
            id: `repost:${targetId}:${identityKey}`,
            type: "repost",
            tsMs: nowMs,
            actor: `@${username}`,
            title: "Your post was reposted",
            body: `@${username} reposted your post`,
            url: `/${username}`,
          });
        }
      } catch {
        // Best-effort only — a missed notification never fails the repost.
      }
    }

    const [publicPost] = await enrichPublicPosts([toPublicFeedPost(record)], identityKey, deps);
    return { ok: true, record, publicPost, repostCount: dedupe.length, idempotent: false };
  } catch {
    return {
      ok: false,
      error: "repost store unavailable — try again in a moment",
      code: "store-unavailable",
      status: 503,
    };
  }
}

/**
 * Remove the caller's repost of a target: record + index ref +
 * dedupe entry. Idempotent — un-reposting what was never reposted
 * (or was already removed) succeeds with removed: false. A leftover
 * dedupe entry with no record is cleaned too.
 */
export async function unrepost(
  args: { caller: RepostCaller; targetAuthor: string; targetId: string },
  deps: FeedRepostDeps = {},
): Promise<UnrepostResult> {
  const store = defaultStore(deps);
  const username = args.caller.username.trim().toLowerCase();
  const identityKey = args.caller.identityKey.trim().toLowerCase();
  const targetAuthor = args.targetAuthor.trim().toLowerCase();
  const targetId = args.targetId.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username) || !identityKey) {
    return { ok: false, error: "sign in with a published page first", code: "bad-caller", status: 403 };
  }
  if (!validTarget(targetAuthor, targetId)) {
    return { ok: false, error: "bad repost target", code: "bad-target", status: 400 };
  }
  const repostOf = `${targetAuthor}:${targetId}`;
  try {
    const callerRecords = await listFeedPostRecords(username, { store });
    const record = callerRecords.find(
      (r) => r.kind === "repost" && r.repostOf === repostOf,
    );
    let removed = false;
    if (record) {
      await removeFeedPostIndexRef(store, record.id);
      await writeFeedPostList(
        store,
        username,
        callerRecords.filter((r) => r.id !== record.id),
      );
      removed = true;
    }
    let dedupe = parseIdentityList(await store.get(feedRepostKey(targetId)));
    if (dedupe.includes(identityKey)) {
      dedupe = dedupe.filter((k) => k !== identityKey);
      await store.set(feedRepostKey(targetId), JSON.stringify(dedupe), FEED_REPOSTS_TTL_MS);
      removed = true;
    }
    return { ok: true, repostCount: dedupe.length, removed };
  } catch {
    return {
      ok: false,
      error: "repost store unavailable — try again in a moment",
      code: "store-unavailable",
      status: 503,
    };
  }
}

/**
 * Attach the M3 read-path fields to public posts: repostCount /
 * viewerReposted (on the post itself, or on its original for a
 * repost), the nested original projection for reposts (allowlist,
 * depth 1, with its own like/reply/repost counts; null = tombstone
 * when the original is gone), and mentionLinks. Fail-soft per piece:
 * a failed lookup degrades that field, never the whole read.
 */
export async function enrichPublicPosts(
  posts: PublicFeedPost[],
  viewerIdentityKey: string | null,
  deps: FeedRepostDeps = {},
): Promise<PublicFeedPost[]> {
  if (posts.length === 0) return posts;
  const store = defaultStore(deps);
  const mentionLinksFor =
    deps.mentionLinks ?? ((mentions: string[]) => resolveMentionLinks(mentions, { store }));

  // Repost state keyed by the ORIGINAL post id (a repost row shows
  // its original's count).
  const stateTargets = posts.map((p) => {
    const ref = p.kind === "repost" ? parseRepostOf(p.repostOf) : null;
    return ref ? ref.postId : p.id;
  });
  const states = await getRepostStates(stateTargets, viewerIdentityKey, { store }).catch(
    () => new Map<string, { count: number; viewerReposted: boolean }>(),
  );

  // Nested originals for repost rows, each fetched once.
  const originalRefs = new Map<string, { author: string; postId: string }>();
  for (const p of posts) {
    if (p.kind !== "repost") continue;
    const ref = parseRepostOf(p.repostOf);
    if (ref) originalRefs.set(ref.postId, ref);
  }
  const originals = new Map<string, PublicFeedPost | null>();
  if (originalRefs.size > 0) {
    const ids = [...originalRefs.keys()];
    const [likeCounts, replyCounts] = await Promise.all([
      getLikeCounts(ids.map((id) => `feed-post:${id}`), viewerIdentityKey, { store }).catch(
        () => new Map<string, { count: number; likedByMe: boolean }>(),
      ),
      getReplyCounts(ids, { store }).catch(() => new Map<string, number>()),
    ]);
    await Promise.all(
      [...originalRefs.values()].map(async (ref) => {
        let record: FeedPostRecord | null = null;
        try {
          record = await getFeedPostRecord(ref.author, ref.postId, { store });
        } catch {
          record = null;
        }
        // Gone (or corrupt repost-of-repost data) → tombstone.
        if (!record || record.kind === "repost") {
          originals.set(ref.postId, null);
          return;
        }
        const likes = likeCounts.get(`feed-post:${ref.postId}`);
        const state = states.get(ref.postId);
        originals.set(
          ref.postId,
          toPublicFeedPost(
            record,
            { count: likes?.count ?? 0, likedByMe: likes?.likedByMe ?? false },
            { count: replyCounts.get(ref.postId) ?? 0 },
            {
              repostCount: state?.count ?? 0,
              viewerReposted: state?.viewerReposted ?? false,
              mentionLinks: await mentionLinksFor(record.mentions).catch(() => []),
            },
          ),
        );
      }),
    );
  }

  // Mention links for the rows themselves, cached by mention set.
  const linkCache = new Map<string, Promise<string[]>>();
  const linksFor = (mentions: string[]): Promise<string[]> => {
    if (mentions.length === 0) return Promise.resolve([]);
    const key = mentions.join(",");
    let hit = linkCache.get(key);
    if (!hit) {
      hit = mentionLinksFor(mentions).catch(() => []);
      linkCache.set(key, hit);
    }
    return hit;
  };

  return Promise.all(
    posts.map(async (p, i) => {
      const state = states.get(stateTargets[i]);
      const ref = p.kind === "repost" ? parseRepostOf(p.repostOf) : null;
      return {
        ...p,
        repostCount: state?.count ?? p.repostCount,
        viewerReposted: state?.viewerReposted ?? p.viewerReposted,
        original: p.kind === "repost" ? (ref ? (originals.get(ref.postId) ?? null) : null) : null,
        mentionLinks: await linksFor(p.mentions ?? []),
      };
    }),
  );
}
