/**
 * offchain-posts — the free Town Hall path (dual-path, Dec 9 2026).
 *
 * A passkey/code user has no wallet to submit an HCS message with, and
 * the server must never submit for them (no operator key, no custody,
 * no operator HBAR spend — see the branch report for the relayed
 * alternative that was NOT built). So free posts live in KV, not on
 * HCS, and are honest about it:
 *
 * - Every off-chain post carries `authorKind: "offchain"` and renders
 *   with a "Free account" badge — never with an HCS receipt, never as
 *   a verified wallet post.
 * - Off-chain posts carry weight 0: they never feed reputation votes,
 *   trust, or activity scores (votes stay wallet-only and
 *   proof-of-payment). They are visible conversation, not proof.
 * - Sequence numbers are NEGATIVE (atomic counter, one per post), so
 *   they can never collide with HCS sequence numbers and any reader
 *   can tell the two apart without a flag.
 * - Same safetyGate content filter and the same moderation (hide) as
 *   wallet posts; a separate 20/day per-identity quota bounds abuse
 *   (the free path moves the abuse bound from "one funded wallet" to
 *   "one handle per day" — the quota is the backstop).
 * - Store-down fails closed: a write the store cannot take answers
 *   503, never a silent drop.
 *
 * Storage: one key per post (`townhall:offchain:post:<seq>`, 10y TTL —
 * effectively permanent, matching HCS posts) plus a capped per-board /
 * per-room index of seqs (newest first, 200 max). The index update is
 * read-modify-write — a known, tiny race (two posts to one board in
 * the same millisecond can drop one index entry; the post key itself
 * is never lost). No list primitive exists in the shared store.
 */
import { getKvStore, type KvStore } from "../store";
import { globalQuotaStore, quotaLimitFromEnv } from "../quota";

export interface OffchainPost {
  /** Negative sequence number (atomic counter) — never collides with HCS seqs. */
  seq: number;
  kind: "post" | "chat";
  /** Forum board, for kind "post". */
  board: string | null;
  /** Chat room, for kind "chat". */
  room: string | null;
  /** Wall-scoped comment target, for kind "post". */
  wall: string | null;
  author: string;
  body: string;
  /** Parent seq: positive = HCS post, negative = off-chain post, null = root. */
  replyTo: number | null;
  /** ISO-8601 creation time. */
  ts: string;
  /** Moderator-hidden (body kept so a future unhide is possible). */
  hidden: boolean;
  hiddenBy?: string | null;
  hiddenAt?: number | null;
}

const POST_KEY_PREFIX = "townhall:offchain:post:";
const SEQ_KEY = "townhall:offchain:seq";
const BOARD_INDEX_PREFIX = "townhall:offchain:board:";
const ROOM_INDEX_PREFIX = "townhall:offchain:room:";
/** Effectively permanent, like HCS posts (the store requires a TTL). */
const POST_TTL_MS = 10 * 365 * 24 * 3_600_000;
/** Index cap per board/room (newest first, oldest trimmed). */
const INDEX_CAP = 200;

/** Daily free-write quota (per identity address). Tunable via env. */
export function offchainWriteQuotaLimit(): number {
  return quotaLimitFromEnv("TOWNHALL_OFFCHAIN_WRITE_DAILY_QUOTA", 20);
}

const OFFCHAIN_WRITE_QUOTA_BUCKET = "townhall:offchain-writes";

export interface OffchainQuotaResult {
  allowed: boolean;
  remaining: number;
  /** 429 body when denied, else null. */
  denied: { status: number; json: unknown } | null;
}

/**
 * Consume one free-write quota unit for an identity address.
 * Fail-closed 503 when the quota store is unreachable.
 */
export async function consumeOffchainWriteQuota(
  identityAddress: string,
): Promise<OffchainQuotaResult> {
  const limit = offchainWriteQuotaLimit();
  let res;
  try {
    res = await globalQuotaStore().consume(
      OFFCHAIN_WRITE_QUOTA_BUCKET,
      identityAddress.toLowerCase(),
      limit,
    );
  } catch (e) {
    console.error(`[townhall] off-chain quota store unreachable: ${e instanceof Error ? e.message : String(e)}`);
    return {
      allowed: false,
      remaining: 0,
      denied: { status: 503, json: { error: "temporarily unavailable — please retry in a moment" } },
    };
  }
  if (!res.allowed) {
    return {
      allowed: false,
      remaining: 0,
      denied: {
        status: 429,
        json: {
          error: "daily free-post limit reached — try again after UTC midnight",
          quota: { limit, remaining: 0, resetsAt: res.resetsAt },
        },
      },
    };
  }
  return { allowed: true, remaining: Math.max(0, limit - res.used), denied: null };
}

function postKey(seq: number): string {
  return `${POST_KEY_PREFIX}${seq}`;
}
function boardIndexKey(board: string): string {
  return `${BOARD_INDEX_PREFIX}${board.toLowerCase()}`;
}
function roomIndexKey(room: string): string {
  return `${ROOM_INDEX_PREFIX}${room.toLowerCase()}`;
}

function parsePost(raw: string | null): OffchainPost | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as OffchainPost;
    if (!p || typeof p.seq !== "number" || typeof p.author !== "string") return null;
    return p;
  } catch {
    return null;
  }
}

async function readIndex(key: string, store: KvStore): Promise<number[]> {
  let raw: string | null = null;
  try {
    raw = await store.get(key);
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? arr.filter((n): n is number => typeof n === "number") : [];
  } catch {
    return [];
  }
}

async function prependIndex(key: string, seq: number, store: KvStore): Promise<void> {
  const seqs = await readIndex(key, store);
  const next = [seq, ...seqs.filter((s) => s !== seq)].slice(0, INDEX_CAP);
  await store.set(key, JSON.stringify(next), POST_TTL_MS);
}

/**
 * Save a free post/chat message. Allocates the negative seq atomically,
 * so concurrent writers never collide.
 */
export async function saveOffchainPost(
  input: Omit<OffchainPost, "seq" | "ts" | "hidden">,
  store: KvStore = getKvStore(),
): Promise<OffchainPost> {
  const n = await store.incr(SEQ_KEY, POST_TTL_MS);
  const post: OffchainPost = {
    ...input,
    seq: -n,
    ts: new Date().toISOString(),
    hidden: false,
  };
  await store.set(postKey(post.seq), JSON.stringify(post), POST_TTL_MS);
  const indexKey = post.kind === "chat" && post.room ? roomIndexKey(post.room) : boardIndexKey(post.board ?? "general");
  await prependIndex(indexKey, post.seq, store);
  return post;
}

/** One off-chain post by seq, or null. */
export async function getOffchainPost(
  seq: number,
  store: KvStore = getKvStore(),
): Promise<OffchainPost | null> {
  if (!Number.isInteger(seq) || seq >= 0) return null;
  let raw: string | null = null;
  try {
    raw = await store.get(postKey(seq));
  } catch {
    return null;
  }
  return parsePost(raw);
}

/** Visible (unhidden) off-chain posts for a board, newest first. */
export async function listOffchainPosts(
  board: string,
  opts: { wall?: string | null } = {},
  store: KvStore = getKvStore(),
): Promise<OffchainPost[]> {
  const seqs = await readIndex(boardIndexKey(board), store);
  if (seqs.length === 0) return [];
  const raws = store.mget
    ? await store.mget(seqs.map(postKey)).catch(() => seqs.map(() => null))
    : await Promise.all(seqs.map((s) => store.get(postKey(s)).catch(() => null)));
  const posts = raws.map(parsePost).filter((p): p is OffchainPost => p !== null && !p.hidden);
  // Three wall states: absent = no filter; null = board posts only
  // (no wall); a string = that wall only. ("wall" in opts) distinguishes
  // null from absent — `??` would collapse them.
  if (!("wall" in opts)) return posts;
  const wall = opts.wall;
  return posts.filter((p) => {
    if (wall === null || wall === undefined) return !p.wall;
    return p.wall?.toLowerCase() === wall.toLowerCase();
  });
}

/** Visible (unhidden) off-chain chat messages for a room, oldest first. */
export async function listOffchainChat(
  room: string,
  store: KvStore = getKvStore(),
): Promise<OffchainPost[]> {
  const seqs = await readIndex(roomIndexKey(room), store);
  if (seqs.length === 0) return [];
  const raws = store.mget
    ? await store.mget(seqs.map(postKey)).catch(() => seqs.map(() => null))
    : await Promise.all(seqs.map((s) => store.get(postKey(s)).catch(() => null)));
  const posts = raws.map(parsePost).filter((p): p is OffchainPost => p !== null && !p.hidden);
  return posts.reverse();
}

/**
 * Hide an off-chain post (moderation). The body is kept so the hide is
 * reversible. Returns false when the post does not exist.
 */
export async function hideOffchainPost(
  seq: number,
  moderator: string,
  store: KvStore = getKvStore(),
): Promise<boolean> {
  const post = await getOffchainPost(seq, store);
  if (!post) return false;
  const hidden: OffchainPost = {
    ...post,
    hidden: true,
    hiddenBy: moderator,
    hiddenAt: Date.now(),
  };
  await store.set(postKey(seq), JSON.stringify(hidden), POST_TTL_MS);
  return true;
}
