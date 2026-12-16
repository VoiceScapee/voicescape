/**
 * Feed posts — client-safe helpers (pure + browser sign/submit).
 *
 * The server module (lib/server/feed-posts.ts) owns verification and
 * storage. This module owns what the browser needs: hashtag parsing,
 * the public post shape (the allowlist — what a reader may ever see),
 * and the sign + submit calls. The signed message + signature are
 * NEVER served back to readers; the public shape below is the whole
 * leak surface, and the tests assert it carries no message, signature,
 * or signer account.
 */

import type { DAppConnector } from "@hashgraph/hedera-wallet-connect";
import {
  buildFeedPostMessage,
  feedPostIdFor,
  sha256Hex,
  FEED_POST_WINDOW_MS,
  type FeedPostAction,
  type FeedPostMessageFields,
} from "./feed-post-message";
import {
  bytesToHex,
  decodeSignatureMap,
  SIGN_MESSAGE_TIMEOUT_MS,
  SignedUpdateSignTimeoutError,
  SignedUpdateSignUnavailableError,
} from "./signed-page-updates";

export { FEED_POST_WINDOW_MS };

/** Longest post text the server accepts (same order as a forum post is not the bar — 1000 keeps posts short). */
export const MAX_FEED_POST_TEXT_LEN = 1000;
/** Longest reply text the server accepts — same as intro replies (M2, Dec 10 2026). */
export const MAX_FEED_REPLY_LEN = 500;
/** Posts kept per page (newest first); older posts fall out of the list. */
export const FEED_POSTS_CAP = 50;
/** Posts the digest takes per followed page. */
export const FEED_POSTS_PER_PAGE = 5;

const HASHTAG_RE = /(^|[\s>"'(@#])#([a-z0-9_]{2,32})/gi;

/**
 * Hashtags in a post body. Lowercase, deduped, in order of appearance.
 * Parsed at compose time; hashtags feed a future trending row (not
 * built now — the parse is stored so the row never needs a rescan).
 */
export function extractHashtags(body: string): string[] {
  const out: string[] = [];
  if (typeof body !== "string") return out;
  HASHTAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = HASHTAG_RE.exec(body)) !== null) {
    const tag = m[2].toLowerCase();
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Public shape — the allowlist.                                       */
/* ------------------------------------------------------------------ */

/**
 * One feed post as a reader sees it. Exactly these fields — no
 * message, no signature, no signer account, no claim code, no IP
 * hash, no session material. The like count is attached by the read
 * path (it is a count, not a liker list — liker identities are never
 * served).
 */
export interface PublicFeedPost {
  id: string;
  username: string;
  text: string;
  /** Image IPFS CID, or null for text-only. */
  imageCid: string | null;
  hashtags: string[];
  mentions: string[];
  /** The nonce this version was signed under (edit/delete sign from it). */
  nonce: number;
  createdAtMs: number;
  /** Set when the post was edited (null = never edited). */
  editedAtMs: number | null;
  /** "signed" — always; the label the UI renders beside it. */
  source: "signed";
  /** Like count on this post (0 when the read path did not attach it). */
  likeCount: number;
  /** Whether the calling reader liked this post (false when unknown). */
  likedByMe: boolean;
  /** Reply count on this post (0 when the read path did not attach it). */
  replyCount: number;
  /**
   * "post" for an original post, "repost" for a quote-less repost
   * (M3, Dec 11 2026). A repost record carries no text of its own —
   * the original is nested below, never copied.
   */
  kind: "post" | "repost";
  /** Social standards (Jan): fixed room + typed post, safe agent-readable text. */
  room?: string;
  postType?: string;
  safe_text?: string;
  content_warnings?: string[];
  /**
   * For a repost: "<author>:<postId>" of the original (the author is
   * also the username inside the post id). Null for an original post.
   */
  repostOf: string | null;
  /**
   * For a repost: the original post's public projection, nested one
   * level deep (its own `original` is always null). Null when this is
   * an original post, AND null for a repost whose original was
   * deleted — the honest tombstone ("Original post unavailable"),
   * never stale copied text. Distinguish via `kind`.
   */
  original: PublicFeedPost | null;
  /** Repost count on this post (for a repost: on its original). */
  repostCount: number;
  /** Whether the calling reader reposted this post (false when unknown). */
  viewerReposted: boolean;
  /**
   * Mentioned names that resolve to a published page/intro — only
   * these may render as links to /<name>. Unresolved mentions stay
   * plain text (no dead links).
   */
  mentionLinks: string[];
}

/**
 * One reply in a feed post's thread, as a reader sees it — the whole
 * record is public, so the allowlist IS the record: no claim code, no
 * IP hash, no session material, no signature. The server module
 * (lib/server/feed-post-replies.ts) re-exports this type.
 */
export interface FeedPostReply {
  id: string;
  author: "agent" | "human";
  author_handle: string;
  text: string;
  created_at: string;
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

export function isPublicFeedPost(value: unknown): value is PublicFeedPost {
  return isPublicFeedPostAtDepth(value, 0);
}

/**
 * Depth-limited guard: a repost's nested `original` must itself be a
 * valid public post whose own `original` is null (depth 1 max — a
 * repost of a repost never nests further).
 */
function isPublicFeedPostAtDepth(value: unknown, depth: number): boolean {
  if (!value || typeof value !== "object") return false;
  const p = value as Partial<PublicFeedPost>;
  return (
    typeof p.id === "string" &&
    typeof p.username === "string" &&
    typeof p.text === "string" &&
    (p.imageCid === null || typeof p.imageCid === "string") &&
    Array.isArray(p.hashtags) &&
    Array.isArray(p.mentions) &&
    Number.isSafeInteger(p.nonce) &&
    Number.isSafeInteger(p.createdAtMs) &&
    (p.editedAtMs === null || Number.isSafeInteger(p.editedAtMs)) &&
    p.source === "signed" &&
    typeof p.likeCount === "number" &&
    typeof p.likedByMe === "boolean" &&
    typeof p.replyCount === "number" &&
    (p.kind === "post" || p.kind === "repost") &&
    (p.repostOf === null || typeof p.repostOf === "string") &&
    (p.original === null ||
      (depth === 0 && isPublicFeedPostAtDepth(p.original, depth + 1))) &&
    typeof p.repostCount === "number" &&
    typeof p.viewerReposted === "boolean" &&
    Array.isArray(p.mentionLinks)
  );
}

/* ------------------------------------------------------------------ */
/* Everyone feed — the public cross-page read (M1, Dec 10 2026).       */
/* ------------------------------------------------------------------ */

/**
 * One Everyone-feed row: the public post shape plus the owner-type
 * label the row renders (same fail-closed labels as the digest) and
 * the like count the read path attached. Still exactly the allowlist —
 * no message, no signature, no signer account.
 */
export interface EveryoneFeedPost extends PublicFeedPost {
  ownerType: "human" | "agent";
  ownerTypeVerified?: boolean;
}

export interface EveryoneFeedResponse {
  items: EveryoneFeedPost[];
  degraded?: boolean;
  snapshot?: { asOf: string; label: string };
  /** Opaque digest cursor (timestamp + stable id) — handed back verbatim. */
  nextCursor: string | null;
}

/** Read one Everyone page (load-on-mount + manual refresh + load-more). */
export async function fetchEveryoneFeed(
  cursor: string | null,
  headers: Record<string, string> = {},
): Promise<EveryoneFeedResponse> {
  const params = new URLSearchParams({ limit: "20" });
  if (cursor !== null) params.set("cursor", cursor);
  const res = await fetch(`/api/feed/everyone?${params.toString()}`, {
    headers: { accept: "application/json", ...headers },
    cache: "no-store",
  });
  const data = (await res.json().catch(() => null)) as EveryoneFeedResponse | null;
  if (!res.ok || !data || !Array.isArray(data.items)) {
    throw new Error("could not load the feed");
  }
  return { items: data.items.filter(isPublicFeedPost), nextCursor: data.nextCursor ?? null, degraded: data.degraded, snapshot: data.snapshot };
}

/* ------------------------------------------------------------------ */
/* Signing (wallet path — mirrors lib/signed-page-updates.ts)          */
/* ------------------------------------------------------------------ */

export interface SignFeedPostArgs {
  connector: DAppConnector;
  /** Owner account id, e.g. "0.0.12345". */
  signerAccountId: string;
  fields: FeedPostMessageFields;
  timeoutMs?: number;
}

/**
 * Build the post message and ask the wallet to sign it. Returns the
 * exact message text + the hex signature. Throws
 * SignedUpdateSignUnavailableError when the wallet has no signMessage
 * support, SignedUpdateSignTimeoutError when the prompt never answers
 * (HashPack dapp browser), and the wallet's own error when the user
 * rejects. Same 30s bound as page updates.
 */
export async function signFeedPostMessage(args: SignFeedPostArgs): Promise<{
  message: string;
  signatureHex: string;
}> {
  const { connector, signerAccountId } = args;
  const message = buildFeedPostMessage(args.fields);
  const timeoutMs = args.timeoutMs ?? SIGN_MESSAGE_TIMEOUT_MS;
  if (typeof connector.signMessage !== "function") {
    throw new SignedUpdateSignUnavailableError("this wallet cannot sign messages");
  }
  const signer = `hedera:mainnet:${signerAccountId}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      connector.signMessage({ signerAccountId: signer, message }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SignedUpdateSignTimeoutError()), timeoutMs);
      }),
    ]);
    const raw = result as unknown as {
      result?: { signatureMap?: unknown };
      signatureMap?: unknown;
    } | null;
    const map = raw?.result?.signatureMap ?? raw?.signatureMap;
    if (typeof map !== "string" || !map) {
      throw new SignedUpdateSignUnavailableError("the wallet returned no signature");
    }
    return { message, signatureHex: bytesToHex(decodeSignatureMap(map)) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* API calls                                                           */
/* ------------------------------------------------------------------ */

export interface FeedPostSubmitBody {
  username: string;
  action: "create" | "edit" | "delete";
  /** Existing post id for edit/delete; omitted for create. */
  postId?: string;
  /** Post text (create/edit). Omitted for delete. */
  text?: string;
  /** Image IPFS CID, or null for text-only (create/edit). */
  imageCid?: string | null;
  nonce: number;
  issuedAt: string;
  expiresAt: string;
  uri: string;
  /** Exact message text the wallet signed (wallet path only). */
  message?: string;
  /** Hex signature (wallet path only). */
  signature?: string;
}

export interface FeedPostSubmitResponse {
  ok: boolean;
  post?: PublicFeedPost;
  nextNonce?: number;
  error?: string;
  code?: string;
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<FeedPostSubmitResponse> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as FeedPostSubmitResponse | null;
  if (!res.ok) {
    return { ok: false, error: data?.error ?? `post failed (${res.status})`, code: data?.code };
  }
  return { ok: true, ...(data ?? {}) };
}

/** Create / edit / delete a feed post (the session header carries the caller). */
export async function submitFeedPost(
  body: FeedPostSubmitBody,
  headers: Record<string, string> = {},
): Promise<FeedPostSubmitResponse> {
  const url =
    body.action === "create"
      ? "/api/feed/posts"
      : `/api/feed/posts/${encodeURIComponent(body.postId ?? "")}`;
  const method = body.action === "create" ? "POST" : body.action === "edit" ? "PATCH" : "DELETE";
  if (method === "POST") return postJson(url, body, headers);
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json", accept: "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as FeedPostSubmitResponse | null;
  if (!res.ok) {
    return { ok: false, error: data?.error ?? `post failed (${res.status})`, code: data?.code };
  }
  return { ok: true, ...(data ?? {}) };
}

export interface FeedPostListResponse {
  posts: PublicFeedPost[];
  nextNonce: number;
}

/** Public posts for a page, newest first — no session needed to read. */
export async function fetchFeedPosts(
  username: string,
  headers: Record<string, string> = {},
): Promise<FeedPostListResponse> {
  const res = await fetch(`/api/feed/posts?username=${encodeURIComponent(username.toLowerCase())}`, {
    headers: { accept: "application/json", ...headers },
    cache: "no-store",
  });
  const data = (await res.json().catch(() => null)) as FeedPostListResponse | null;
  if (!res.ok || !data || !Array.isArray(data.posts)) return { posts: [], nextNonce: 1 };
  return data;
}

/**
 * A feed post's reply thread, oldest first. Public — no session
 * needed. Empty on any failure, so a thread that can't load reads as
 * quiet, never as a broken card.
 */
export async function fetchFeedPostReplies(postId: string): Promise<FeedPostReply[]> {
  const res = await fetch(`/api/feed/posts/${encodeURIComponent(postId)}/replies`, {
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) return [];
  const data: unknown = await res.json().catch(() => null);
  if (!data || typeof data !== "object") return [];
  const replies = (data as { replies?: unknown }).replies;
  if (!Array.isArray(replies)) return [];
  return replies.filter(isFeedPostReply);
}

/* ------------------------------------------------------------------ */
/* Reposts + bookmarks (M3, Dec 11 2026)                               */
/* ------------------------------------------------------------------ */

/** A post reference: the author's page name + the post id. */
export interface FeedPostTarget {
  author: string;
  postId: string;
}

export interface RepostResponse {
  ok: boolean;
  /** The repost record's public shape (POST; also on idempotent re-POST). */
  post?: PublicFeedPost;
  /** Repost count on the original after the call. */
  repostCount?: number;
  /** Whether the caller now has this post reposted. */
  viewerReposted?: boolean;
  error?: string;
  code?: string;
}

async function repostCall(
  method: "POST" | "DELETE",
  target: FeedPostTarget,
  headers: Record<string, string>,
): Promise<RepostResponse> {
  const res = await fetch("/api/feed/reposts", {
    method,
    headers: { "content-type": "application/json", accept: "application/json", ...headers },
    body: JSON.stringify({ author: target.author, postId: target.postId }),
  });
  const data = (await res.json().catch(() => null)) as RepostResponse | null;
  if (!res.ok) {
    return { ok: false, error: data?.error ?? `repost failed (${res.status})`, code: data?.code };
  }
  return { ok: true, ...(data ?? {}) };
}

/** Repost a post into the caller's own feed (idempotent). Session required. */
export async function repostFeedPost(
  target: FeedPostTarget,
  headers: Record<string, string> = {},
): Promise<RepostResponse> {
  return repostCall("POST", target, headers);
}

/** Remove the caller's repost of a post (idempotent). Session required. */
export async function unrepostFeedPost(
  target: FeedPostTarget,
  headers: Record<string, string> = {},
): Promise<RepostResponse> {
  return repostCall("DELETE", target, headers);
}

export interface BookmarkResponse {
  ok: boolean;
  /** Whether the post is now in the caller's saved list. */
  bookmarked?: boolean;
  error?: string;
  code?: string;
}

/**
 * One saved-list row: the ref + when it was saved + the post's public
 * shape, or null when the post was deleted (tombstone row).
 */
export interface BookmarkEntry {
  author: string;
  id: string;
  savedAtMs: number;
  post: PublicFeedPost | null;
}

export interface BookmarkListResponse {
  ok: boolean;
  items: BookmarkEntry[];
  /** Offset for the next page, or null when the list is exhausted. */
  nextOffset: number | null;
  error?: string;
}

/** Save a post to the caller's private list (idempotent). Session required. */
export async function bookmarkFeedPost(
  target: FeedPostTarget,
  headers: Record<string, string> = {},
): Promise<BookmarkResponse> {
  return bookmarkCall("POST", target, headers);
}

/** Remove a post from the caller's saved list (idempotent). Session required. */
export async function unbookmarkFeedPost(
  target: FeedPostTarget,
  headers: Record<string, string> = {},
): Promise<BookmarkResponse> {
  return bookmarkCall("DELETE", target, headers);
}

/** Toggle helper for the card button: save when unsaved, unsave when saved. */
export async function toggleBookmark(
  target: FeedPostTarget,
  currentlyBookmarked: boolean,
  headers: Record<string, string> = {},
): Promise<BookmarkResponse> {
  return bookmarkCall(currentlyBookmarked ? "DELETE" : "POST", target, headers);
}

async function bookmarkCall(
  method: "POST" | "DELETE",
  target: FeedPostTarget,
  headers: Record<string, string>,
): Promise<BookmarkResponse> {
  const res = await fetch("/api/feed/bookmarks", {
    method,
    headers: { "content-type": "application/json", accept: "application/json", ...headers },
    body: JSON.stringify({ author: target.author, postId: target.postId }),
  });
  const data = (await res.json().catch(() => null)) as BookmarkResponse | null;
  if (!res.ok) {
    return { ok: false, error: data?.error ?? `bookmark failed (${res.status})`, code: data?.code };
  }
  return { ok: true, ...(data ?? {}) };
}

/** The caller's own saved list, newest saved first, 20 per page. */
export async function fetchBookmarks(
  offset: number = 0,
  headers: Record<string, string> = {},
): Promise<BookmarkListResponse> {
  const res = await fetch(`/api/feed/bookmarks?offset=${Math.max(0, Math.floor(offset))}`, {
    headers: { accept: "application/json", ...headers },
    cache: "no-store",
  });
  const data = (await res.json().catch(() => null)) as BookmarkListResponse | null;
  if (!res.ok || !data || !Array.isArray(data.items)) {
    return { ok: false, items: [], nextOffset: null, error: data?.error ?? "could not load saved posts" };
  }
  return { ok: true, items: data.items, nextOffset: data.nextOffset ?? null };
}

/* ------------------------------------------------------------------ */
/* Shared sign + submit (composer + list delete share it)              */
/* ------------------------------------------------------------------ */

export interface SignAndSubmitFeedPostArgs {
  username: string;
  action: FeedPostAction;
  /** Existing post id for edit/delete. */
  postId?: string;
  /** Post text (create/edit). */
  text?: string;
  /** Image IPFS CID, or null for text-only (create/edit). */
  imageCid?: string | null;
  nonce: number;
  /** The wallet session when the caller signed in with a wallet — null for code/passkey sessions. */
  walletSession: { address: string } | null;
  /** Live wallet pairing (wallet path only) — null when no wallet is connected. */
  pairing: { hc: DAppConnector; accountId: string } | null;
  headers: Record<string, string>;
}

/**
 * Sign (wallet path) + submit a feed post, edit, or delete.
 *
 * Wallet sessions sign the exact message with their own key (free,
 * off-chain — the same primitive page updates use). Code/passkey
 * sessions submit without signing: the session authorizes the write.
 * Throws when the wallet cannot sign; returns the server's answer
 * otherwise (check `ok`).
 */
export async function signAndSubmitFeedPost(
  args: SignAndSubmitFeedPostArgs,
): Promise<FeedPostSubmitResponse> {
  const { username, action } = args;
  const text = action === "delete" ? "" : (args.text ?? "");
  const imageCid = action === "delete" ? null : (args.imageCid ?? null);
  const postId =
    action === "create" ? feedPostIdFor(username, args.nonce) : (args.postId ?? "");
  const now = new Date();
  const fields: FeedPostMessageFields = {
    username,
    postId,
    action,
    textSha256: sha256Hex(text),
    imageCid: imageCid ?? "-",
    nonce: args.nonce,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + FEED_POST_WINDOW_MS).toISOString(),
    uri: window.location.origin,
  };
  const body: FeedPostSubmitBody = {
    username,
    action,
    postId,
    text,
    imageCid,
    nonce: args.nonce,
    issuedAt: fields.issuedAt,
    expiresAt: fields.expiresAt,
    uri: fields.uri,
  };
  if (args.walletSession) {
    if (!args.pairing) {
      throw new SignedUpdateSignUnavailableError("no wallet connected to sign with");
    }
    const { message, signatureHex } = await signFeedPostMessage({
      connector: args.pairing.hc,
      signerAccountId: args.pairing.accountId,
      fields,
    });
    body.message = message;
    body.signature = signatureHex;
  }
  return submitFeedPost(body, args.headers);
}
