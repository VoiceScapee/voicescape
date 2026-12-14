/**
 * Feed bookmarks — a private saved-posts list per identity (M3,
 * Dec 11 2026).
 *
 * Model: `feed-bookmarks:<identityKey>` holds an array of post refs
 * {author, id, savedAtMs}, newest saved first, cap 200 (oldest
 * evicted — stated in the UI copy), TTL 365d refreshed on every
 * write. Identity key mirrors likes: wallet address lowercase, or
 * `code:<handle>` for code/passkey sessions (likerKeyFor).
 *
 * Private by construction: the list is keyed by the caller's own
 * identity, reads resolve only the caller's list, and bookmarks
 * never appear in any public projection, count, or notification.
 * A saved post that was deleted resolves to a tombstone row
 * (post: null) so the owner can unsave it — never stale copied text.
 *
 * Rate: quota bucket `bookmark_feed`, 100 toggle writes/day per
 * identity, fail-closed. Idempotent add/remove still count as
 * toggles only when they change the list — a no-op retry is free.
 * Bookmarks never feed the trust score or any ranking.
 */

import { getKvStore, type KvStore } from "./store";
import { createQuotaStore } from "./quota";
import { FEED_POST_ID_RE } from "../feed-post-message";
import type { BookmarkEntry } from "../feed-posts";
import {
  getFeedPostRecord,
  toPublicFeedPost,
  FEED_POSTS_TTL_MS,
} from "./feed-posts";
import { enrichPublicPosts, type FeedRepostDeps } from "./feed-reposts";
import { getLikeCounts } from "./feed-likes";
import { getReplyCounts } from "./feed-post-replies";

/** Saved posts kept per identity; the oldest fall out past this. */
export const BOOKMARKS_CAP = 200;
/** Bookmark toggle writes per identity per UTC day. */
export const BOOKMARK_DAILY_LIMIT = 100;
/** Saved-list page size for the read route. */
export const BOOKMARKS_PAGE_SIZE = 20;

export interface BookmarkRef {
  author: string;
  id: string;
  savedAtMs: number;
}

/** KV key holding one identity's saved list. */
export function feedBookmarksKey(identityKey: string): string {
  return `feed-bookmarks:${identityKey.trim().toLowerCase()}`;
}

function isBookmarkRef(value: unknown): value is BookmarkRef {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<BookmarkRef>;
  return (
    typeof r.author === "string" &&
    /^[a-z0-9_-]{3,32}$/.test(r.author) &&
    typeof r.id === "string" &&
    FEED_POST_ID_RE.test(r.id) &&
    Number.isSafeInteger(r.savedAtMs)
  );
}

function parseBookmarkList(raw: string | null): BookmarkRef[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter(isBookmarkRef);
  } catch {
    return [];
  }
}

export interface FeedBookmarkDeps {
  store?: KvStore;
  nowMs?: () => number;
  /** Mention-link resolution override, passed through to enrichment. */
  mentionLinks?: FeedRepostDeps["mentionLinks"];
}

function defaultStore(deps: FeedBookmarkDeps): KvStore {
  return deps.store ?? getKvStore();
}

async function readList(store: KvStore, identityKey: string): Promise<BookmarkRef[]> {
  return parseBookmarkList(await store.get(feedBookmarksKey(identityKey)));
}

async function writeList(
  store: KvStore,
  identityKey: string,
  refs: BookmarkRef[],
): Promise<void> {
  await store.set(
    feedBookmarksKey(identityKey),
    JSON.stringify(refs.slice(0, BOOKMARKS_CAP)),
    FEED_POSTS_TTL_MS,
  );
}

export type ToggleBookmarkResult =
  | { ok: true; bookmarked: boolean; changed: boolean }
  | { ok: false; error: string; code: string; status: number };

function validTarget(author: string, postId: string): boolean {
  return (
    /^[a-z0-9_-]{3,32}$/.test(author) &&
    FEED_POST_ID_RE.test(postId) &&
    postId.startsWith(`feed:${author}:`)
  );
}

/**
 * Add or remove one bookmark for the caller's own identity.
 * Idempotent both ways. Adding requires the post to exist (a
 * bookmark on a ghost is a 404); removing never does, so tombstone
 * rows can always be unsaved. Only a write that changes the list
 * spends quota.
 */
export async function setBookmark(
  args: {
    identityKey: string;
    author: string;
    postId: string;
    bookmarked: boolean;
  },
  deps: FeedBookmarkDeps = {},
): Promise<ToggleBookmarkResult> {
  const store = defaultStore(deps);
  const nowMs = (deps.nowMs ?? (() => Date.now()))();
  const identityKey = args.identityKey.trim().toLowerCase();
  const author = args.author.trim().toLowerCase();
  const postId = args.postId.trim().toLowerCase();
  if (!identityKey) {
    return { ok: false, error: "sign in first", code: "bad-caller", status: 401 };
  }
  if (!validTarget(author, postId)) {
    return { ok: false, error: "bad bookmark target", code: "bad-target", status: 400 };
  }
  try {
    const list = await readList(store, identityKey);
    const present = list.some((r) => r.id === postId);
    if (args.bookmarked === present) {
      return { ok: true, bookmarked: present, changed: false };
    }
    if (args.bookmarked) {
      const post = await getFeedPostRecord(author, postId, { store });
      if (!post) {
        return { ok: false, error: "post not found — it may have been deleted", code: "not-found", status: 404 };
      }
    }
    const quota = await createQuotaStore(store).consume(
      "bookmark_feed",
      identityKey,
      BOOKMARK_DAILY_LIMIT,
      new Date(nowMs),
    );
    if (!quota.allowed) {
      return {
        ok: false,
        error: `daily bookmark limit reached (${BOOKMARK_DAILY_LIMIT}/day) — back tomorrow`,
        code: "rate-limited",
        status: 429,
      };
    }
    const next = args.bookmarked
      ? [{ author, id: postId, savedAtMs: nowMs }, ...list]
      : list.filter((r) => r.id !== postId);
    await writeList(store, identityKey, next);
    return { ok: true, bookmarked: args.bookmarked, changed: true };
  } catch {
    return {
      ok: false,
      error: "bookmark store unavailable — try again in a moment",
      code: "store-unavailable",
      status: 503,
    };
  }
}

/**
 * The caller's own saved list, newest saved first, one page of
 * BOOKMARKS_PAGE_SIZE from `offset`. Refs resolve to allowlisted
 * public posts (likes/replies/repost state attached for the owner);
 * a deleted post is a tombstone row (post: null). Own-only by
 * construction — the identity key IS the list key.
 */
export async function listBookmarks(
  identityKey: string,
  offset: number = 0,
  deps: FeedBookmarkDeps = {},
): Promise<{ items: BookmarkEntry[]; nextOffset: number | null; total: number }> {
  const store = defaultStore(deps);
  const key = identityKey.trim().toLowerCase();
  let list: BookmarkRef[] = [];
  try {
    list = await readList(store, key);
  } catch {
    list = [];
  }
  const start = Math.max(0, Math.floor(offset) || 0);
  const page = list.slice(start, start + BOOKMARKS_PAGE_SIZE);
  const nextOffset = start + BOOKMARKS_PAGE_SIZE < list.length ? start + BOOKMARKS_PAGE_SIZE : null;

  const records = await Promise.all(
    page.map(async (ref) => {
      try {
        return await getFeedPostRecord(ref.author, ref.id, { store });
      } catch {
        return null;
      }
    }),
  );
  const liveIds = records.flatMap((r) => (r ? [r.id] : []));
  const [likeCounts, replyCounts] = await Promise.all([
    getLikeCounts(liveIds.map((id) => `feed-post:${id}`), key, { store }).catch(
      () => new Map<string, { count: number; likedByMe: boolean }>(),
    ),
    getReplyCounts(liveIds, { store }).catch(() => new Map<string, number>()),
  ]);
  const publics = records.map((record) => {
    if (!record) return null;
    const likes = likeCounts.get(`feed-post:${record.id}`);
    return toPublicFeedPost(
      record,
      { count: likes?.count ?? 0, likedByMe: likes?.likedByMe ?? false },
      { count: replyCounts.get(record.id) ?? 0 },
    );
  });
  const livePublics = publics.flatMap((p) => (p ? [p] : []));
  const enriched = await enrichPublicPosts(livePublics, key, {
    store,
    mentionLinks: deps.mentionLinks,
  }).catch(() => livePublics);
  const enrichedById = new Map(enriched.map((p) => [p.id, p]));

  return {
    items: page.map((ref) => ({
      author: ref.author,
      id: ref.id,
      savedAtMs: ref.savedAtMs,
      post: enrichedById.get(ref.id) ?? null,
    })),
    nextOffset,
    total: list.length,
  };
}
