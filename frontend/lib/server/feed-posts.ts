/**
 * Feed posts — server verification + storage.
 *
 * A feed post is a free signed off-chain message (D2, Brandon Dec 9
 * 2026): the owner signs a short message with their OWN wallet key —
 * off-chain, no transaction — and this module verifies the signature
 * against the page owner's registered key before the post is served.
 * Code/passkey sessions post without a wallet signature: the verified
 * session itself authorizes the post (dual-path, Dec 9 2026), and the
 * record says which path authorized it. The dapp never sees a private
 * key; it only ever verifies a signature.
 *
 * Trust model (read the trade-off before reusing this):
 * - The post carries NO on-chain receipt. A reader can verify the
 *   signature (the record keeps the message + signature), but there is
 *   no transaction proving the post happened at a given time. That is
 *   the honest cost of zero gas — and the UI says so in plain words:
 *   "Signed — not on-chain." Forum (Town Hall) posts stay HCS and stay
 *   labeled as such.
 * - Only the page owner can post as a page: wallet path verifies the
 *   signature against the key the mirror node reports for the Registry
 *   owner's account; code/passkey path requires the verified session's
 *   handle to be the page's handle, and the page to exist on-chain or
 *   as a free off-chain page. Replay is blocked twice: a strictly
 *   increasing per-username nonce (claimed atomically) and a 15-minute
 *   signature freshness window.
 * - Fail closed everywhere: mirror unreachable, owner unconfirmable,
 *   unsupported key type, bad signature, stale nonce, blocked content
 *   — all reject, nothing is stored on any of those paths.
 * - No server spend anywhere in this path: no chain calls, no fees.
 *   One KV list per page (newest 50), one KV read per digest page.
 *   Plus one global index of references (`feed-posts:index`, M1 Dec 10
 *   2026) so the Everyone view can read across pages without a scan —
 *   refs only, capped 500, maintained inside submitFeedPost.
 *
 * The public shape is the allowlist in lib/feed-posts.ts: id, username,
 * text, image CID, hashtags, mentions, nonce, timestamps, source, like
 * count. The message + signature + signer account are NEVER served —
 * the digest test asserts this the same way part 1 asserted it for
 * signed page updates.
 */

import { createHash } from "crypto";
import { contentWarnings, normalizePostType, normalizeRoom, safeText } from "@/lib/social-standards";
import { getKvStore, type KvStore } from "./store";
import { tursoDualWrite } from "./turso-feed";
import {
  fetchHederaAccountKey,
  requireAppOrigin,
  verifyHederaMessageSignature,
} from "./townhall/auth";
import { defaultRegistryPort } from "./townhall/registry-check";
import { checkContent } from "./townhall/content-filter";
import { lookupBlockpage } from "./mcp-tools";
import { getOffchainPage } from "./offchain-pages";
import { getIntroByHandle } from "./agent-intros";
import { appendInbox, extractMentions, snippet, type SocialNotif } from "./notify";
import { longZeroToAccountId } from "../session-message";
import {
  buildFeedPostMessage,
  feedPostIdFor,
  parseFeedPostMessage,
  sha256Hex,
  validateFeedPostMessage,
  FEED_POST_ID_RE,
  type FeedPostMessageFields,
} from "../feed-post-message";
import {
  extractHashtags,
  FEED_POSTS_CAP,
  MAX_FEED_POST_TEXT_LEN,
  type PublicFeedPost,
} from "../feed-posts";

/** How long a page's post list lives (refreshed on every write). */
export const FEED_POSTS_TTL_MS = 365 * 24 * 3600_000;
/** Nonce claims outlive the signature window so a retry can't double-claim. */
const NONCE_CLAIM_TTL_MS = 15 * 60_000 + 5 * 60_000;
/** Counter key TTL: posts live a year; the counter must outlive them. */
const NONCE_COUNTER_TTL_MS = 366 * 24 * 3600_000;
/** Posts per page per UTC day — a spam bound, not a quota to sell. */
export const FEED_POSTS_DAILY_LIMIT = 20;
/**
 * Max mention notifications one post/reply sends (M3, Dec 11 2026).
 * All mentions are parsed and stored; only the first this many
 * non-self mentions notify — the rest render as plain text.
 */
export const MENTION_NOTIFY_CAP = 5;

/**
 * The mentions that get a notification: first MENTION_NOTIFY_CAP
 * non-self names, in order of appearance. Pure — shared by the post
 * and reply create paths.
 */
export function mentionNotifyTargets(mentions: string[], selfUsername: string): string[] {
  const self = selfUsername.trim().toLowerCase();
  return mentions.filter((m) => m !== self).slice(0, MENTION_NOTIFY_CAP);
}

export interface FeedPostRecord {
  id: string;
  username: string;
  text: string;
  /** Image IPFS CID, or null for text-only. */
  imageCid: string | null;
  hashtags: string[];
  mentions: string[];
  nonce: number;
  createdAtMs: number;
  /** Set when the post was edited (null = never edited). */
  editedAtMs: number | null;
  /** Which path authorized this version: wallet signature, or code/passkey session. */
  authMethod: "wallet" | "code" | "passkey";
  /** Owner account id (0.0.x) whose key verified the signature — wallet path only. */
  signerAccountId: string | null;
  /** Exact message text that was signed — wallet path only. */
  message: string | null;
  /** Lowercase hex signature, no 0x prefix — wallet path only. */
  signature: string | null;
  source: "signed";
  /**
   * Record variant (M3, Dec 11 2026). Absent on records written
   * before M3 — those are original posts. "repost" records carry
   * text "" and point at the original via repostOf; the original's
   * text is never copied into the repost record.
   */
  kind?: "post" | "repost";
  /** For kind "repost": "<author>:<postId>" of the original. */
  repostOf?: string | null;
}

/** KV key holding a page's post list (JSON array, newest first). */
export function feedPostsKey(username: string): string {
  return `feed-posts:${username.toLowerCase()}`;
}

/** KV key holding a page's last-used post nonce. */
export function feedPostNonceKey(username: string): string {
  return `feed-post:nonce:${username.toLowerCase()}`;
}

/** KV key claiming one (username, nonce) pair. */
export function feedPostNonceClaimKey(username: string, nonce: number): string {
  return `feed-post:nonce-claim:${username.toLowerCase()}:${nonce}`;
}

/** KV key for the per-username daily post count (UTC day). */
export function feedPostRateLimitKey(username: string, dayKey: string): string {
  return `feed-post:rl:${username.toLowerCase()}:${dayKey}`;
}

/**
 * Global everyone-feed index (M1, Dec 10 2026) — references only.
 *
 * KvStore has no scan, and posts live one list per username, so the
 * Everyone view reads a single maintained index instead of scanning
 * every page. A ref is (username, postId, createdAtMs), newest first,
 * capped at 500 — references, never denormalized posts, so index drift
 * is impossible by construction: the reader re-reads each post from
 * its own per-page list and skips refs whose record is gone (a deleted
 * post's ref is removed at delete time; an expired list's refs are
 * skipped by the reader's backfill walk).
 *
 * Maintained inside submitFeedPost's step-8 write, in the same try as
 * the list write: a failed index write fails the post, never silently
 * diverges. The index write goes FIRST — a ref pointing at a post whose
 * list write then fails is a dangling ref the reader skips, while a
 * stored post with no ref would be silently invisible to Everyone.
 */
export const FEED_POSTS_INDEX_KEY = "feed-posts:index";
export const FEED_POSTS_INDEX_CAP = 500;

export interface FeedPostIndexRef {
  username: string;
  postId: string;
  createdAtMs: number;
}

function isFeedPostIndexRef(value: unknown): value is FeedPostIndexRef {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<FeedPostIndexRef>;
  return (
    typeof r.username === "string" &&
    /^[a-z0-9_-]{3,32}$/.test(r.username) &&
    typeof r.postId === "string" &&
    FEED_POST_ID_RE.test(r.postId) &&
    Number.isSafeInteger(r.createdAtMs)
  );
}

/** Read the global index, newest first (corrupt rows never served). */
export async function readFeedPostsIndex(store: KvStore): Promise<FeedPostIndexRef[]> {
  let raw: string | null;
  try {
    raw = await store.get(FEED_POSTS_INDEX_KEY);
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter(isFeedPostIndexRef);
  } catch {
    return [];
  }
}

async function writeFeedPostsIndex(store: KvStore, refs: FeedPostIndexRef[]): Promise<void> {
  await store.set(FEED_POSTS_INDEX_KEY, JSON.stringify(refs), FEED_POSTS_TTL_MS);
}

/** Prepend a ref (create) — newest first, deduped by post id, capped. */
export async function addFeedPostIndexRef(store: KvStore, ref: FeedPostIndexRef): Promise<void> {
  const refs = await readFeedPostsIndex(store);
  const next = [ref, ...refs.filter((r) => r.postId !== ref.postId)].slice(
    0,
    FEED_POSTS_INDEX_CAP,
  );
  await writeFeedPostsIndex(store, next);
}

/** Remove a ref (delete) — a no-op write is skipped. */
export async function removeFeedPostIndexRef(store: KvStore, postId: string): Promise<void> {
  const refs = await readFeedPostsIndex(store);
  const next = refs.filter((r) => r.postId !== postId);
  if (next.length === refs.length) return;
  await writeFeedPostsIndex(store, next);
}

function sigFingerprint(signature: string): string {
  return createHash("sha256").update(signature.toLowerCase()).digest("hex");
}

function isRecord(value: unknown): value is FeedPostRecord {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<FeedPostRecord>;
  return (
    typeof r.id === "string" &&
    FEED_POST_ID_RE.test(r.id) &&
    typeof r.username === "string" &&
    /^[a-z0-9_-]{3,32}$/.test(r.username) &&
    typeof r.text === "string" &&
    (r.imageCid === null || (typeof r.imageCid === "string" && /^[A-Za-z0-9]{1,128}$/.test(r.imageCid))) &&
    Array.isArray(r.hashtags) &&
    Array.isArray(r.mentions) &&
    Number.isSafeInteger(r.nonce) &&
    (r.nonce as number) >= 1 &&
    Number.isSafeInteger(r.createdAtMs) &&
    (r.editedAtMs === null || Number.isSafeInteger(r.editedAtMs)) &&
    (r.authMethod === "wallet" || r.authMethod === "code" || r.authMethod === "passkey") &&
    (r.signerAccountId === null || (typeof r.signerAccountId === "string" && /^0\.0\.\d+$/.test(r.signerAccountId))) &&
    (r.message === null || typeof r.message === "string") &&
    (r.signature === null || (typeof r.signature === "string" && /^[0-9a-f]{128}$/.test(r.signature))) &&
    r.source === "signed" &&
    // M3 variant: absent kind = original post (pre-M3 records). A
    // repost must name its original as "<author>:<feed post id>".
    (r.kind === undefined || r.kind === "post" || r.kind === "repost") &&
    (r.repostOf === undefined ||
      r.repostOf === null ||
      (typeof r.repostOf === "string" &&
        /^[a-z0-9_-]{3,32}:feed:[a-z0-9_-]{3,32}:[1-9][0-9]*$/.test(r.repostOf))) &&
    (r.kind !== "repost" || typeof r.repostOf === "string")
  );
}

function parsePostList(raw: string | null): FeedPostRecord[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter(isRecord);
  } catch {
    return [];
  }
}

/** M3 read-path attachments for the public projection (all defaulted). */
export interface PublicFeedPostExtra {
  repostCount?: number;
  viewerReposted?: boolean;
  /** Nested original projection for a repost; null = tombstone. */
  original?: PublicFeedPost | null;
  mentionLinks?: string[];
}

/** Project one stored record onto the public allowlist (never the message/signature). */
export function toPublicFeedPost(
  record: FeedPostRecord,
  likes: { count: number; likedByMe: boolean } = { count: 0, likedByMe: false },
  replies: { count: number } = { count: 0 },
  extra: PublicFeedPostExtra = {},
): PublicFeedPost {
  const kind = record.kind === "repost" ? "repost" : "post";
  return {
    id: record.id,
    username: record.username,
    text: record.text,
    imageCid: record.imageCid,
    hashtags: [...record.hashtags],
    mentions: [...record.mentions],
    nonce: record.nonce,
    createdAtMs: record.createdAtMs,
    editedAtMs: record.editedAtMs,
    source: "signed",
    likeCount: likes.count,
    likedByMe: likes.likedByMe,
    replyCount: replies.count,
    kind,
    repostOf: kind === "repost" ? (record.repostOf ?? null) : null,
    // Originals never nest; a repost nests the read path's projection
    // of its original, or null (tombstone) when it did not attach one.
    original: kind === "repost" ? (extra.original ?? null) : null,
    repostCount: extra.repostCount ?? 0,
    viewerReposted: extra.viewerReposted ?? false,
    mentionLinks: extra.mentionLinks ? [...extra.mentionLinks] : [],
    room: normalizeRoom((record as { room?: unknown }).room),
    postType: normalizePostType((record as { postType?: unknown }).postType),
    safe_text: safeText(record.text),
    content_warnings: contentWarnings(record.text),
  };
}

/** Injectable lookups for mention-link resolution (tests stub these). */
export interface MentionLinkDeps {
  store?: KvStore;
  /** On-chain page lookup (defaults to the Registry read). */
  lookupPage?: (username: string) => Promise<FeedPostOwnerLookup>;
  /** Free off-chain page lookup. */
  lookupOffchainPage?: (username: string) => Promise<unknown>;
  /** Intro lookup by handle. */
  lookupIntro?: (handle: string) => Promise<unknown>;
}

/** Mention names checked for link resolution per post (read-path bound). */
export const MENTION_LINK_CHECK_CAP = 10;

/**
 * Which mentioned names may render as links (M3): a name resolves
 * when it has a published page — on-chain or free off-chain — or a
 * posted intro. Fail-soft: any lookup failure leaves the name as
 * plain text, never a dead link and never a failed read. Checks at
 * most the first MENTION_LINK_CHECK_CAP names.
 */
export async function resolveMentionLinks(
  mentions: string[],
  deps: MentionLinkDeps = {},
): Promise<string[]> {
  const store = deps.store ?? getKvStore();
  // On-chain check via the cached Registry resolve (owner non-null =
  // page found) — NOT lookupBlockpage, which loads the full page.
  const lookupPage =
    deps.lookupPage ??
    (async (username: string) => ({
      found: (await defaultRegistryPort().resolveOwner(username)) !== null,
    }));
  const lookupOffchainPage =
    deps.lookupOffchainPage ?? ((username: string) => getOffchainPage(username, store));
  const lookupIntro = deps.lookupIntro ?? ((handle: string) => getIntroByHandle(handle, store));
  const names = [...new Set(mentions.map((m) => m.trim().toLowerCase()).filter(Boolean))].slice(
    0,
    MENTION_LINK_CHECK_CAP,
  );
  const resolved = await Promise.all(
    names.map(async (name) => {
      // Cheap KV checks first; the cached Registry resolve last.
      try {
        if ((await lookupOffchainPage(name)) !== null) return name;
      } catch {
        // Plain text.
      }
      try {
        if ((await lookupIntro(name)) !== null) return name;
      } catch {
        // Plain text.
      }
      try {
        if ((await lookupPage(name)).found) return name;
      } catch {
        // Plain text.
      }
      return null;
    }),
  );
  return resolved.filter((n): n is string => n !== null);
}

/** Minimal owner lookup shape the submit path needs (lookupBlockpage fits it). */
export interface FeedPostOwnerLookup {
  found: boolean;
  owner_account?: string | null;
  owner_evm?: string | null;
  ipfs_hash?: string | null;
}

/** A verified session, as the route hands it in (wallet, code, or passkey). */
export interface FeedPostCaller {
  address: string;
  authMethod?: "wallet" | "code" | "passkey";
  /** Handle — code/passkey sessions only. */
  username?: string;
}

export type FeedPostAuth =
  | { kind: "wallet"; message: string; signature: string }
  | { kind: "session"; session: FeedPostCaller };

export interface FeedPostDeps {
  store?: KvStore;
  nowMs?: () => number;
  /** Origin posts must be addressed to. Defaults to requireAppOrigin(). */
  origin?: () => string | null;
  /** On-chain owner lookup (defaults to the Registry read). */
  lookupPage?: (username: string) => Promise<FeedPostOwnerLookup>;
  /** Free off-chain page lookup (defaults to the off-chain store). */
  lookupOffchainPage?: (username: string) => Promise<{ username: string } | null>;
  /** Mirror-node account-key lookup. */
  fetchAccountKey?: (accountId: string) => Promise<{ keyHex: string; keyType: string } | null>;
  /** Content safety gate (defaults to the Town Hall filter). */
  checkText?: (text: string) => { allowed: boolean; reason?: string };
  /** Mentioned username → owner wallet for the mention notification. */
  resolveOwner?: (username: string) => Promise<string | null>;
  /** Mention notifier (defaults to the inbox append). Tests inject a spy. */
  notifyMention?: (wallet: string, notif: SocialNotif) => Promise<void>;
}

function defaultDeps(deps: FeedPostDeps): Required<
  Pick<
    FeedPostDeps,
    | "store"
    | "nowMs"
    | "origin"
    | "lookupPage"
    | "lookupOffchainPage"
    | "fetchAccountKey"
    | "checkText"
    | "resolveOwner"
    | "notifyMention"
  >
> {
  const store = deps.store ?? getKvStore();
  return {
    store,
    nowMs: deps.nowMs ?? (() => Date.now()),
    origin: deps.origin ?? requireAppOrigin,
    lookupPage: deps.lookupPage ?? lookupBlockpage,
    lookupOffchainPage:
      deps.lookupOffchainPage ?? ((username: string) => getOffchainPage(username, store)),
    fetchAccountKey: deps.fetchAccountKey ?? fetchHederaAccountKey,
    checkText: deps.checkText ?? ((text: string) => checkContent(text, "feed post")),
    resolveOwner:
      deps.resolveOwner ?? ((username: string) => defaultRegistryPort().resolveOwner(username)),
    notifyMention: deps.notifyMention ?? ((wallet, notif) => appendInbox(store, wallet, notif)),
  };
}

function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** Read a page's post list, newest first (corrupt rows never served). */
export async function listFeedPostRecords(
  username: string,
  deps: FeedPostDeps = {},
): Promise<FeedPostRecord[]> {
  const d = defaultDeps(deps);
  let raw: string | null;
  try {
    raw = await d.store.get(feedPostsKey(username));
  } catch {
    return [];
  }
  return parsePostList(raw);
}

/** Public posts for a page, newest first (no like counts — the read path attaches them). */
export async function listFeedPosts(
  username: string,
  deps: FeedPostDeps = {},
  limit: number = FEED_POSTS_CAP,
): Promise<PublicFeedPost[]> {
  const records = await listFeedPostRecords(username, deps);
  return records.slice(0, Math.max(0, limit)).map((r) => toPublicFeedPost(r));
}

/**
 * Read several pages' post lists in one batch (the Everyone read path:
 * index get + mget of the pages that can contribute to the returned
 * page). Uses the store's mget when it has one, one get per key
 * otherwise. Corrupt rows never served — each list parses through the
 * same validator as the single-page read.
 */
export async function listFeedPostRecordsMany(
  usernames: string[],
  store: KvStore,
): Promise<Map<string, FeedPostRecord[]>> {
  const out = new Map<string, FeedPostRecord[]>();
  const keys = usernames.map((u) => feedPostsKey(u));
  let raws: (string | null)[];
  try {
    raws = store.mget
      ? await store.mget(keys)
      : await Promise.all(keys.map((k) => store.get(k)));
  } catch {
    raws = keys.map(() => null);
  }
  usernames.forEach((u, i) => out.set(u.toLowerCase(), parsePostList(raws[i] ?? null)));
  return out;
}

/** One post by id, or null. */
export async function getFeedPostRecord(
  username: string,
  postId: string,
  deps: FeedPostDeps = {},
): Promise<FeedPostRecord | null> {
  const records = await listFeedPostRecords(username, deps);
  return records.find((r) => r.id === postId) ?? null;
}

/** Next nonce for a username (last used + 1, starting at 1). */
export async function getNextFeedPostNonce(
  username: string,
  deps: FeedPostDeps = {},
): Promise<number> {
  const d = defaultDeps(deps);
  let counter: number | null = null;
  try {
    const raw = await d.store.get(feedPostNonceKey(username));
    const n = raw === null ? NaN : Number(raw);
    if (Number.isSafeInteger(n) && n >= 0) counter = n;
  } catch {
    counter = null;
  }
  if (counter !== null) return counter + 1;
  const records = await listFeedPostRecords(username, deps);
  const max = records.reduce((m, r) => Math.max(m, r.nonce), 0);
  return max + 1;
}

async function writePostList(
  store: KvStore,
  username: string,
  records: FeedPostRecord[],
): Promise<void> {
  await store.set(feedPostsKey(username), JSON.stringify(records.slice(0, FEED_POSTS_CAP)), FEED_POSTS_TTL_MS);
}

/**
 * Write a page's post list (M3: the reposts module stores repost
 * records in the reposter's list through this — same key, cap, TTL).
 */
export async function writeFeedPostList(
  store: KvStore,
  username: string,
  records: FeedPostRecord[],
): Promise<void> {
  await writePostList(store, username, records);
}

/** Record a username's last-used post nonce (M3 repost create). */
export async function writeFeedPostNonce(
  store: KvStore,
  username: string,
  nonce: number,
): Promise<void> {
  await store.set(feedPostNonceKey(username), String(nonce), NONCE_COUNTER_TTL_MS);
}

export interface SubmitFeedPostInput {
  username: string;
  action: "create" | "edit" | "delete";
  /** Existing post id for edit/delete. */
  postId?: string;
  /** Post text (create/edit). */
  text?: string;
  /** Image IPFS CID, or null for text-only (create/edit). */
  imageCid?: string | null;
  nonce: number;
  issuedAt: string;
  expiresAt: string;
  uri: string;
  /** How the caller proves they own the page. */
  auth: FeedPostAuth;
}

export type SubmitFeedPostResult =
  | { ok: true; record: FeedPostRecord; publicPost: PublicFeedPost; replayed: boolean; nextNonce: number }
  | { ok: false; error: string; code: string; status: number };

/**
 * Verify + store a feed post. Steps, in order — each fails closed,
 * nothing is stored on any failure path:
 * 1. Shape: username, action, text length, image CID.
 * 2. Rebuild the canonical message from the fields; the wallet path's
 *    submitted text must match it exactly (the signature covers exactly
 *    these fields). The session path builds the same canonical message
 *    for the record (message/signature stay null — the session is the
 *    proof, and the record says so).
 * 3. Semantic message validation (app, origin, 15-minute freshness).
 * 4. Content safety gate (create/edit).
 * 5. Authorization — wallet path: on-chain owner lookup + signature
 *    verified against the mirror-node key for the owner's account
 *    (Ed25519 or ECDSA secp256k1, the same verifier page updates use).
 *    Session path: code/passkey session whose handle IS the page, and
 *    the page exists on-chain or as a free off-chain page. A wallet
 *    session may never take the session path — it must sign.
 * 6. Nonce must be strictly greater than the last used nonce (claimed
 *    atomically; the identical signature re-presented is an idempotent
 *    replay, not an error).
 * 7. Daily cap (create only): 20 posts/day per page.
 * 8. Apply + store. Create notifies @mentioned users (existing
 *    `mention` type, fail-soft — a missed notification never fails
 *    the post).
 */
export async function submitFeedPost(
  input: SubmitFeedPostInput,
  deps: FeedPostDeps = {},
): Promise<SubmitFeedPostResult> {
  const d = defaultDeps(deps);
  const nowMs = d.nowMs();
  const username = (input.username ?? "").trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
    return { ok: false, error: "bad username", code: "bad-username", status: 400 };
  }
  const action = input.action;
  if (action !== "create" && action !== "edit" && action !== "delete") {
    return { ok: false, error: "bad action", code: "bad-action", status: 400 };
  }
  if (!Number.isSafeInteger(input.nonce) || input.nonce < 1) {
    return { ok: false, error: "bad nonce", code: "bad-nonce", status: 400 };
  }

  // 1. Shape + text binding.
  const text = action === "delete" ? "" : (input.text ?? "");
  if (action !== "delete") {
    const trimmed = text.trim();
    if (!trimmed) {
      return { ok: false, error: "a post needs some text", code: "empty-text", status: 400 };
    }
    if (text.length > MAX_FEED_POST_TEXT_LEN) {
      return {
        ok: false,
        error: `post is too long (max ${MAX_FEED_POST_TEXT_LEN} characters)`,
        code: "text-too-long",
        status: 400,
      };
    }
  }
  const imageCid = action === "delete" ? "-" : (input.imageCid ?? null);
  if (imageCid !== "-" && imageCid !== null && !/^[A-Za-z0-9]{1,128}$/.test(imageCid)) {
    return { ok: false, error: "bad image CID", code: "bad-image", status: 400 };
  }
  const postId =
    action === "create"
      ? feedPostIdFor(username, input.nonce)
      : (input.postId ?? "").trim().toLowerCase();
  if (!FEED_POST_ID_RE.test(postId) || !postId.startsWith(`feed:${username}:`)) {
    return { ok: false, error: "bad post id", code: "bad-post-id", status: 400 };
  }

  const fields: FeedPostMessageFields = {
    username,
    postId,
    action,
    textSha256: sha256Hex(text),
    imageCid: imageCid === null ? "-" : imageCid,
    nonce: input.nonce,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
    uri: input.uri,
  };
  let rebuilt: string;
  try {
    rebuilt = buildFeedPostMessage(fields);
  } catch {
    return { ok: false, error: "malformed feed post", code: "bad-message", status: 400 };
  }

  // 2–3. Message shape + freshness (both paths bind the same message).
  let origin: string | null;
  try {
    origin = d.origin();
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : "origin configuration error",
      code: "bad-message",
      status: 500,
    };
  }
  const parsed = parseFeedPostMessage(rebuilt);
  if (!parsed) {
    return { ok: false, error: "unrecognized feed-post message format", code: "bad-message", status: 400 };
  }
  const v = validateFeedPostMessage(rebuilt, { nowMs, expectedOrigin: origin });
  if (!v.ok) {
    return { ok: false, error: v.reason ?? "invalid feed-post message", code: "bad-message", status: 400 };
  }

  // 4. Content safety (create/edit).
  if (action !== "delete") {
    const check = d.checkText(text);
    if (!check.allowed) {
      return { ok: false, error: check.reason ?? "content blocked", code: "content-blocked", status: 400 };
    }
  }

  // 5. Authorization.
  let authMethod: "wallet" | "code" | "passkey";
  let signerAccountId: string | null = null;
  let message: string | null = null;
  let signature: string | null = null;

  if (input.auth.kind === "wallet") {
    authMethod = "wallet";
    // 2b. The submitted text must be exactly the canonical message.
    if (typeof input.auth.message !== "string" || input.auth.message !== rebuilt) {
      return {
        ok: false,
        error: "signed message does not match the post — rebuild it and sign again",
        code: "bad-message",
        status: 400,
      };
    }
    const sig = (input.auth.signature ?? "").trim().replace(/^0x/i, "").toLowerCase();
    if (!/^[0-9a-f]{128}$/.test(sig)) {
      return { ok: false, error: "malformed signature", code: "bad-signature", status: 400 };
    }
    // On-chain owner lookup. A failed lookup is "cannot confirm" (503),
    // never "not the owner".
    let page: FeedPostOwnerLookup;
    try {
      page = await d.lookupPage(username);
    } catch {
      return {
        ok: false,
        error: "could not confirm the page owner — try again in a moment",
        code: "mirror-unavailable",
        status: 503,
      };
    }
    if (!page.found) {
      return { ok: false, error: "page is not registered on-chain", code: "owner-unknown", status: 404 };
    }
    const ownerAccount =
      page.owner_account ?? (page.owner_evm ? longZeroToAccountId(page.owner_evm) : null);
    if (!ownerAccount || !/^0\.0\.\d+$/.test(ownerAccount)) {
      return {
        ok: false,
        error: "could not confirm the page owner — try again in a moment",
        code: "mirror-unavailable",
        status: 503,
      };
    }
    let key: { keyHex: string; keyType: string } | null;
    try {
      key = await d.fetchAccountKey(ownerAccount);
    } catch {
      return {
        ok: false,
        error: "could not load the page owner's public key — try again in a moment",
        code: "mirror-unavailable",
        status: 503,
      };
    }
    if (!key) {
      return {
        ok: false,
        error: "could not load the page owner's public key — try again in a moment",
        code: "mirror-unavailable",
        status: 503,
      };
    }
    const keyType = (key.keyType ?? "").toUpperCase();
    if (keyType !== "ED25519" && keyType !== "ECDSA_SECP256K1" && keyType !== "ECDSA") {
      return {
        ok: false,
        error: `this wallet's key type (${key.keyType}) cannot sign feed posts — use an Ed25519 or ECDSA wallet`,
        code: "unsupported-key",
        status: 422,
      };
    }
    // Same verifier page updates use — no second verifier.
    const valid = verifyHederaMessageSignature({
      message: rebuilt,
      signatureHex: sig,
      keyHex: key.keyHex,
      keyType: key.keyType,
    });
    if (!valid) {
      return {
        ok: false,
        error: "signature does not match the page owner's wallet",
        code: "bad-signature",
        status: 401,
      };
    }
    signerAccountId = ownerAccount;
    message = rebuilt;
    signature = sig;
  } else {
    // Session path: code/passkey only. A wallet session must sign —
    // its token alone never authorizes a post.
    const session = input.auth.session;
    if (session.authMethod !== "code" && session.authMethod !== "passkey") {
      return {
        ok: false,
        error: "wallet sessions must sign the post — sign the message and send it again",
        code: "must-sign",
        status: 401,
      };
    }
    if ((session.username ?? "").trim().toLowerCase() !== username) {
      return {
        ok: false,
        error: "this sign-in belongs to a different page",
        code: "wrong-page",
        status: 403,
      };
    }
    // The page must exist — on-chain, or as a free off-chain page.
    let onChain = false;
    let offChain = false;
    try {
      onChain = (await d.lookupPage(username)).found;
    } catch {
      onChain = false;
    }
    if (!onChain) {
      try {
        offChain = (await d.lookupOffchainPage(username)) !== null;
      } catch {
        offChain = false;
      }
    }
    if (!onChain && !offChain) {
      return { ok: false, error: "page does not exist", code: "owner-unknown", status: 404 };
    }
    authMethod = session.authMethod;
  }

  // 6. Load the list. For edit/delete the target must exist BEFORE the
  // nonce is claimed — a failed edit must not burn the nonce, or the
  // next attempt answers 409 (nonce-reused) instead of 404.
  let records: FeedPostRecord[];
  try {
    records = await listFeedPostRecords(username, deps);
  } catch {
    return {
      ok: false,
      error: "post store unavailable — try again in a moment",
      code: "store-unavailable",
      status: 503,
    };
  }
  if (action !== "create" && !records.some((r) => r.id === postId)) {
    return { ok: false, error: "post not found", code: "not-found", status: 404 };
  }
  // A repost has no text of its own — it cannot be edited (M3).
  // Delete stays allowed; the canonical un-repost route also cleans
  // the dedupe array (a plain delete leaves it, and re-reposting
  // self-heals — see lib/server/feed-reposts.ts).
  if (action === "edit" && records.find((r) => r.id === postId)?.kind === "repost") {
    return { ok: false, error: "a repost can't be edited", code: "bad-action", status: 400 };
  }
  // 6b. Nonce monotonicity + atomic claim. The identical signature
  // re-presented is an idempotent replay (client retry after a dropped
  // response); any other use of the nonce is a conflict.
  const lastNonce = records.reduce((m, r) => Math.max(m, r.nonce), 0);
  let counterNonce = 0;
  try {
    const raw = await d.store.get(feedPostNonceKey(username));
    const n = raw === null ? NaN : Number(raw);
    if (Number.isSafeInteger(n) && n >= 0) counterNonce = n;
  } catch {
    counterNonce = 0;
  }
  const lastUsed = Math.max(lastNonce, counterNonce);
  if (input.nonce < lastUsed) {
    return {
      ok: false,
      error: "this post was already superseded — fetch a fresh post and sign again",
      code: "nonce-reused",
      status: 409,
    };
  }
  if (input.nonce === lastUsed && lastUsed > 0) {
    // Replay only when the stored version matches exactly.
    const existing = records.find((r) => r.nonce === input.nonce);
    if (
      existing &&
      existing.id === postId &&
      existing.text === text &&
      existing.signature === signature &&
      existing.message === message
    ) {
      return {
        ok: true,
        record: existing,
        publicPost: toPublicFeedPost(existing),
        replayed: true,
        nextNonce: lastUsed + 1,
      };
    }
    return {
      ok: false,
      error: "this post nonce was already used — fetch a fresh post and sign again",
      code: "nonce-reused",
      status: 409,
    };
  }
  const claimKey = feedPostNonceClaimKey(username, input.nonce);
  let claimed: boolean;
  try {
    claimed = await d.store.setNx(claimKey, sigFingerprint(signature ?? `${authMethod}:${postId}`), NONCE_CLAIM_TTL_MS);
  } catch {
    return {
      ok: false,
      error: "post store unavailable — try again in a moment",
      code: "store-unavailable",
      status: 503,
    };
  }
  if (!claimed) {
    return {
      ok: false,
      error: "this post nonce was already used — fetch a fresh post and sign again",
      code: "nonce-reused",
      status: 409,
    };
  }

  // 7. Daily cap (create only).
  if (action === "create") {
    const rlKey = feedPostRateLimitKey(username, utcDayKey(nowMs));
    try {
      const used = await d.store.incr(rlKey, 24 * 3600_000);
      if (used > FEED_POSTS_DAILY_LIMIT) {
        return {
          ok: false,
          error: `daily post limit reached (${FEED_POSTS_DAILY_LIMIT}/day) — back tomorrow`,
          code: "rate-limited",
          status: 429,
        };
      }
    } catch {
      // A broken counter fails closed — an unbounded post path is worse
      // than a rejected post.
      return {
        ok: false,
        error: "post store unavailable — try again in a moment",
        code: "store-unavailable",
        status: 503,
      };
    }
  }

  // 8. Apply + store.
  let record: FeedPostRecord;
  if (action === "create") {
    record = {
      id: postId,
      username,
      text,
      imageCid: imageCid === "-" ? null : imageCid,
      hashtags: extractHashtags(text),
      mentions: extractMentions(text),
      nonce: input.nonce,
      createdAtMs: nowMs,
      editedAtMs: null,
      authMethod,
      signerAccountId,
      message,
      signature,
      source: "signed",
    };
    records = [record, ...records];
  } else if (action === "edit") {
    const idx = records.findIndex((r) => r.id === postId);
    if (idx < 0) {
      return { ok: false, error: "post not found", code: "not-found", status: 404 };
    }
    const prev = records[idx];
    record = {
      ...prev,
      text,
      imageCid: imageCid === "-" ? null : imageCid,
      hashtags: extractHashtags(text),
      mentions: extractMentions(text),
      nonce: input.nonce,
      editedAtMs: nowMs,
      authMethod,
      signerAccountId,
      message,
      signature,
    };
    records = [...records.slice(0, idx), record, ...records.slice(idx + 1)];
  } else {
    const idx = records.findIndex((r) => r.id === postId);
    if (idx < 0) {
      return { ok: false, error: "post not found", code: "not-found", status: 404 };
    }
    record = records[idx];
    records = [...records.slice(0, idx), ...records.slice(idx + 1)];
  }
  try {
    // Index first: a ref pointing at a post whose list write then
    // fails is a dangling ref the reader skips; a stored post with no
    // ref would be silently invisible to Everyone. Edits leave the
    // index alone — createdAtMs never changes, the ref already exists.
    if (action === "create") {
      await addFeedPostIndexRef(d.store, { username, postId, createdAtMs: nowMs });
    } else if (action === "delete") {
      await removeFeedPostIndexRef(d.store, postId);
    }
    await writePostList(d.store, username, records);
    await d.store.set(feedPostNonceKey(username), String(input.nonce), NONCE_COUNTER_TTL_MS);
    await tursoDualWrite(action, record); // env-flagged, fail-soft; KV stays source of truth
  } catch {
    return {
      ok: false,
      error: "post store unavailable — try again in a moment",
      code: "store-unavailable",
      status: 503,
    };
  }

  // Mentions (create only): the existing `mention` notification type,
  // written at post time — the sweep reads forum/chat, not KV posts,
  // so write-time is the path that reaches the inbox. Fail-soft: a
  // missed notification never fails the post. Self-mentions skipped.
  if (action === "create") {
    // Cap: first MENTION_NOTIFY_CAP non-self mentions notify (M3).
    for (const mentioned of mentionNotifyTargets(record.mentions, username)) {
      try {
        const wallet = await d.resolveOwner(mentioned);
        if (!wallet) continue;
        await d.notifyMention(wallet.toLowerCase(), {
          id: `mention:feed:${record.id}:${mentioned}`,
          type: "mention",
          tsMs: nowMs,
          actor: `@${username}`,
          title: "You were mentioned",
          body: `@${username} mentioned you: "${snippet(record.text)}"`,
          url: `/${username}`,
        });
      } catch {
        // One bad mention must not fail the post.
      }
    }
  }

  return {
    ok: true,
    record,
    publicPost: toPublicFeedPost(record),
    replayed: false,
    nextNonce: input.nonce + 1,
  };
}
