/**
 * Wallet-signed follows — pure, framework-free core shared by the API
 * routes and unit tests.
 *
 * Storage layout (string KV values, JSON arrays):
 *   follows:<wallet-lowercase>   → ["alice","bob"]   (private: only the
 *                                            wallet's own session may read)
 *   followers:<username>         → ["0xabc…","0xdef…"] (public follower
 *                                            count; wallets are the only
 *                                            identifier Voicescape stores)
 *
 * Follows are wallet-signed: every write requires a verified session and
 * the follower is always the session's wallet address. Voicescape never
 * holds funds — following is free and moves no value.
 */

import type { PublicFeedPost } from "./feed-posts";

/** Minimal string store surface — KvStore satisfies this. */
export interface FollowStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs: number): Promise<void>;
  del(key: string): Promise<void>;
}

/** Minimal registry surface — the real port is in lib/server/townhall/registry-check. */
export interface FollowRegistry {
  /**
   * The page owner's address in EVM 0x… form plus the on-chain owner type,
   * or null when the username is not registered. Null on any read failure
   * is treated as unknown — the caller must not mistake an outage for an
   * unregistered name (the route turns this into a 503, not a 404).
   */
  resolvePage(username: string): Promise<{ owner: string; ownerType: 0 | 1 } | null>;
}

/** Follows persist for a year; every write refreshes the TTL. */
export const FOLLOWS_TTL_MS = 365 * 24 * 60 * 60 * 1000;

/** Usernames are the on-chain registry's shape: lowercase, 3–32 chars. */
export const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;

export function followsKey(wallet: string): string {
  return `follows:${wallet.trim().toLowerCase()}`;
}

export function followersKey(username: string): string {
  return `followers:${username.trim().toLowerCase()}`;
}

function parseStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === "string");
  } catch {
    return [];
  }
}

/** The caller's own following list (normalized, deduped, insertion-ordered). */
export async function readFollowList(store: FollowStore, wallet: string): Promise<string[]> {
  return parseStringArray(await store.get(followsKey(wallet)));
}

/** Public follower count for a page. */
export async function followerCount(store: FollowStore, username: string): Promise<number> {
  return parseStringArray(await store.get(followersKey(username))).length;
}

/** The wallets following a page (raw follower list, insertion-ordered). */
export async function readFollowerWallets(store: FollowStore, username: string): Promise<string[]> {
  return parseStringArray(await store.get(followersKey(username)));
}

/** How many pages a wallet follows (public count of its following list). */
export async function followingCount(store: FollowStore, wallet: string): Promise<number> {
  return (await readFollowList(store, wallet)).length;
}

/**
 * The four starter pages a new feed offers with one tap (D18, Brandon
 * Dec 9 2026 — exactly these four, no others): Brandon, the Voicescape
 * Web Series page, Information in Motion's own page, and Danny's page.
 * All four confirmed live Dec 9. Labels are plain words, not claims.
 */
export interface SeededFollow {
  username: string;
  label: string;
}

export const SEEDED_FOLLOWS: SeededFollow[] = [
  { username: "user-10424063", label: "Brandon — founder" },
  { username: "voicescape-webseries", label: "Voicescape Web Series" },
  { username: "informinmotion", label: "Information in Motion" },
  { username: "danny", label: "Danny" },
];

/** Shortened wallet address for display when no page name resolves. */
export function shortWalletAddress(addr: string): string {
  return addr.length > 14 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

/**
 * One public follow-list entry. The full wallet address is never served:
 * a follower is shown by their page name when one resolves, otherwise by
 * a shortened address. No claim codes, hashes, or session material ever
 * live in these rows — the allowlist is exactly these three fields.
 */
export interface PublicFollowEntry {
  username: string | null;
  ownerType: "human" | "agent" | null;
  label: string;
}

export function toPublicFollowEntry(
  wallet: string,
  resolved: { username: string; ownerType: "human" | "agent" } | null,
): PublicFollowEntry {
  if (resolved) {
    return { username: resolved.username, ownerType: resolved.ownerType, label: `@${resolved.username}` };
  }
  return { username: null, ownerType: null, label: shortWalletAddress(wallet) };
}

/** Mutual-follow signal from the two one-way facts. */
export function computeMutual(youFollowThem: boolean, theyFollowYou: boolean): {
  youFollowThem: boolean;
  theyFollowYou: boolean;
  mutual: boolean;
} {
  return { youFollowThem, theyFollowYou, mutual: youFollowThem && theyFollowYou };
}

async function writeFollowList(store: FollowStore, wallet: string, list: string[]): Promise<void> {
  await store.set(followsKey(wallet), JSON.stringify(list), FOLLOWS_TTL_MS);
}

async function writeFollowers(store: FollowStore, username: string, wallets: string[]): Promise<void> {
  await store.set(followersKey(username), JSON.stringify(wallets), FOLLOWS_TTL_MS);
}

export type FollowError = "invalid-username" | "unknown-username" | "self-follow";

export type FollowResult =
  | { ok: true; following: string[] }
  | { ok: false; error: FollowError };

export interface FollowArgs {
  store: FollowStore;
  /** Session wallet address (any form — normalized internally). */
  wallet: string;
  /** Page username the wallet wants to follow. */
  username: string;
  registry: FollowRegistry;
}

/**
 * Follow a page. Validates the username, resolves it on-chain (404 when
 * unknown), rejects self-follows, and dedupes repeat follows.
 */
export async function followPage(args: FollowArgs): Promise<FollowResult> {
  const { store, registry } = args;
  const username = args.username.trim().toLowerCase();
  if (!USERNAME_RE.test(username)) return { ok: false, error: "invalid-username" };

  const page = await registry.resolvePage(username);
  if (!page) return { ok: false, error: "unknown-username" };

  const me = args.wallet.trim().toLowerCase();
  if (page.owner.trim().toLowerCase() === me) return { ok: false, error: "self-follow" };

  const following = await readFollowList(store, me);
  if (!following.includes(username)) {
    following.push(username);
    await writeFollowList(store, me, following);
    const followers = parseStringArray(await store.get(followersKey(username)));
    if (!followers.includes(me)) {
      followers.push(me);
      await writeFollowers(store, username, followers);
    }
  } else {
    // Still refresh the TTL so an active follower never silently expires.
    await writeFollowList(store, me, following);
  }
  return { ok: true, following };
}

/** Unfollow a page. Idempotent — unfollowing twice is not an error. */
export async function unfollowPage(
  store: FollowStore,
  wallet: string,
  username: string,
): Promise<string[]> {
  const me = wallet.trim().toLowerCase();
  const name = username.trim().toLowerCase();
  const following = (await readFollowList(store, me)).filter((u) => u !== name);
  await writeFollowList(store, me, following);
  const followers = parseStringArray(await store.get(followersKey(name))).filter((w) => w !== me);
  await writeFollowers(store, name, followers);
  return following;
}

/* ------------------------------------------------------------------ */
/* Chronological digest: pure merge, newest first.                     */
/* ------------------------------------------------------------------ */

/**
 * One digest row. Tips come from mirror-node TipSent events (proven
 * on-chain); posts come from the Town Hall forum; updates are a followed
 * page's own signed page update (free, signed off-chain — the summary is
 * a generic one-liner like "Title updated", never page content);
 * feed-posts are a followed page's own free signed feed posts (the full
 * text, never the signed message or the signature). `tsMs`
 * is epoch milliseconds — the merge sorts on it only. `id` is a stable
 * per-row identity used for cursor pagination (tip: tx link, post: forum
 * seq, update: history nonce, feed-post: post id); absent on rows built by older callers.
 */
export type DigestItem =
  | {
      kind: "tip";
      id?: string;
      username: string;
      ownerType: "human" | "agent";
      /**
       * Whether the ownerType label is backed by the on-chain record
       * (AGENT with operator + purpose disclosed). Absent/undefined is
       * unverified (fail-closed) — the label is self-declared (Clearance F2).
       */
      ownerTypeVerified?: boolean;
      from: string;
      amountHbar: number;
      tsMs: number;
      txLink: string | null;
    }
  | {
      kind: "post";
      id?: string;
      username: string;
      ownerType: "human" | "agent";
      /**
       * Whether the ownerType label is backed by the on-chain record
       * (AGENT with operator + purpose disclosed). Absent/undefined is
       * unverified (fail-closed) — the label is self-declared (Clearance F2).
       */
      ownerTypeVerified?: boolean;
      board: string;
      body: string;
      tsMs: number;
    }
  | {
      kind: "update";
      id?: string;
      username: string;
      ownerType: "human" | "agent";
      /**
       * Whether the ownerType label is backed by the on-chain record
       * (AGENT with operator + purpose disclosed). Absent/undefined is
       * unverified (fail-closed) — the label is self-declared (Clearance F2).
       */
      ownerTypeVerified?: boolean;
      /** Generic one-line summary ("Title updated") — never page content. */
      summary: string;
      tsMs: number;
    }
  | {
      /**
       * A followed page's own feed post: a free signed off-chain message
       * (D2) — the UI labels it "Signed — not on-chain", unlike the
       * HCS forum `post` rows. `body` is the full post text (max 1000
       * chars); the signed message + signature are never in this row.
       */
      kind: "feed-post";
      id?: string;
      username: string;
      ownerType: "human" | "agent";
      /**
       * Whether the ownerType label is backed by the on-chain record
       * (AGENT with operator + purpose disclosed). Absent/undefined is
       * unverified (fail-closed) — the label is self-declared (Clearance F2).
       */
      ownerTypeVerified?: boolean;
      body: string;
      imageCid?: string | null;
      hashtags: string[];
      tsMs: number;
      /** Like count on this post (attached by the read path). */
      likeCount?: number;
      /** Whether the calling reader liked this post. */
      likedByMe?: boolean;
      /** Reply count on this post (attached by the read path). */
      replyCount?: number;
      /** M3: "repost" rows nest the original; absent reads as "post". */
      postKind?: "post" | "repost";
      /** M3: "<author>:<postId>" for repost rows, else null/absent. */
      repostOf?: string | null;
      /** M3: nested original projection; null = tombstone. */
      original?: PublicFeedPost | null;
      /** M3: repost count (attached by the read path). */
      repostCount?: number;
      /** M3: whether the calling reader reposted it. */
      viewerReposted?: boolean;
      /** M3: mentioned names in the body. */
      mentions?: string[];
      /** M3: mentioned names that resolve to a page/intro (linkable). */
      mentionLinks?: string[];
    };

/**
 * Merge digest rows newest-first. No ranking, no algorithmic ordering —
 * strictly chronological. Stable: equal timestamps keep insertion order.
 */
export function mergeDigestItems(items: DigestItem[]): DigestItem[] {
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => b.item.tsMs - a.item.tsMs || a.i - b.i)
    .map(({ item }) => item);
}

/** Pad an EVM address to a 32-byte topic for mirror-node topic filters. */
export function padTopicAddress(evmAddress: string): string {
  const hex = evmAddress.trim().toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(hex)) throw new Error("padTopicAddress: not an EVM address");
  return `0x${"0".repeat(24)}${hex}`;
}

/* ------------------------------------------------------------------ */
/* Cursor pagination over a merged digest window.                      */
/* ------------------------------------------------------------------ */

/**
 * Opaque cursor for one digest row: its timestamp plus its stable id.
 * The client never builds or reads it — it just hands it back. A cursor
 * from a changed feed (new rows landed) still works: rows at the same
 * timestamp are matched by id, and an unknown id falls back to "older
 * than this timestamp", so pagination never repeats or skips a whole
 * page — at worst it drops rows sharing the cursor's exact millisecond.
 */
export interface DigestCursor {
  tsMs: number;
  id: string;
}

function digestItemKey(item: DigestItem): string {
  if (item.id) return item.id;
  return `${item.kind}:${item.username}:${item.tsMs}`;
}

export function encodeDigestCursor(item: DigestItem): string {
  const payload: DigestCursor = { tsMs: item.tsMs, id: digestItemKey(item) };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeDigestCursor(cursor: string | null | undefined): DigestCursor | null {
  if (!cursor) return null;
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    if (!parsed || typeof parsed !== "object") return null;
    const { tsMs, id } = parsed as { tsMs?: unknown; id?: unknown };
    if (typeof tsMs !== "number" || !Number.isFinite(tsMs)) return null;
    if (typeof id !== "string" || !id) return null;
    return { tsMs, id };
  } catch {
    return null;
  }
}

/**
 * Slice one page out of an already-merged (newest-first) digest window.
 * `limit` is clamped to 1–20. Returns the page plus the cursor for the
 * next page, or null when the window is exhausted. An invalid cursor
 * behaves like no cursor (first page) — a bad cursor is never an error.
 */
export function paginateDigestItems(
  items: DigestItem[],
  limit: number,
  cursor: string | null | undefined,
): { page: DigestItem[]; nextCursor: string | null } {
  const pageSize = Math.min(20, Math.max(1, Math.floor(limit) || 20));
  let start = 0;
  const decoded = decodeDigestCursor(cursor);
  if (decoded) {
    const at = items.findIndex(
      (item) => item.tsMs === decoded.tsMs && digestItemKey(item) === decoded.id,
    );
    if (at >= 0) {
      start = at + 1;
    } else {
      // Cursor row is gone (feed moved on): resume before its timestamp.
      start = items.findIndex((item) => item.tsMs < decoded.tsMs);
      if (start < 0) start = items.length;
    }
  }
  const page = items.slice(start, start + pageSize);
  const nextCursor =
    start + page.length < items.length && page.length > 0
      ? encodeDigestCursor(page[page.length - 1])
      : null;
  return { page, nextCursor };
}
