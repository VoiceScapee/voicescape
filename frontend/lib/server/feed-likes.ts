/**
 * Feed likes — server verification + storage (D3, Brandon Dec 9 2026:
 * one like, NOT a reaction set).
 *
 * A like is a free signed off-chain message on the same path as the
 * post object: the liker signs a short message with their OWN wallet
 * key — off-chain, no transaction — and this module verifies the
 * signature against the liker's registered key (mirror node) before
 * the count moves. Code/passkey sessions like without a wallet
 * signature: the verified session itself authorizes the like
 * (dual-path, Dec 9 2026). The dapp never sees a private key.
 *
 * Storage: one JSON array per target, `feed-likes:<target>`, holding
 * liker keys (wallet address lowercase, or `code:<handle>` for
 * code/passkey sessions). The count is the array length. Liker
 * identities are NEVER served — reads return `{ count, likedByMe }`
 * only. One like per liker per target; liking twice is idempotent.
 *
 * HARD RULE: reactions NEVER feed the trust score — no like-farming.
 * Nothing in this module imports the trust score, and no trust-score
 * input reads a like count (verified by grep + the weights test in
 * lib/server/trust-score.test.ts).
 *
 * A new like notifies the author with the existing `reaction`
 * notification type (added to lib/notify-types.ts for this build —
 * the notify sweep does not need to carry it: likes are written at
 * write-time, like follow events, not swept). Unlikes never notify.
 * Fail closed everywhere: bad signature, stale nonce, unknown target
 * — all reject, nothing is stored on any of those paths.
 */

import { createHash } from "crypto";
import { getKvStore, type KvStore } from "./store";
import {
  fetchHederaAccountKey,
  requireAppOrigin,
  verifyHederaMessageSignature,
} from "./townhall/auth";
import { defaultRegistryPort } from "./townhall/registry-check";
import { appendInbox, type SocialNotif } from "./notify";
import { getIntroByHandle } from "./agent-intros";
import {
  buildFeedLikeMessage,
  isLikeTarget,
  parseFeedLikeMessage,
  parseLikeTarget,
  validateFeedLikeMessage,
  type FeedLikeMessageFields,
} from "../feed-like-message";
import { getFeedPostRecord } from "./feed-posts";

/** How long a target's like list lives (refreshed on every write). */
export const FEED_LIKES_TTL_MS = 365 * 24 * 3600_000;
/** Nonce claims outlive the signature window so a retry can't double-claim. */
const NONCE_CLAIM_TTL_MS = 15 * 60_000 + 5 * 60_000;
/** Liker-nonce counters outlive the likes they guard. */
const NONCE_COUNTER_TTL_MS = 366 * 24 * 3600_000;

/** KV key holding a target's liker list (JSON array of liker keys). */
export function feedLikesKey(target: string): string {
  return `feed-likes:${target}`;
}

/** KV key holding a liker's last-used like nonce. */
export function feedLikeNonceKey(likerKey: string): string {
  return `feed-like:nonce:${likerKey}`;
}

/** KV key claiming one (liker, nonce) pair. */
export function feedLikeNonceClaimKey(likerKey: string, nonce: number): string {
  return `feed-like:nonce-claim:${likerKey}:${nonce}`;
}

/**
 * The liker identity a count is keyed on. Wallet sessions: the session
 * address (lowercase). Code/passkey sessions: `code:<handle>` — the
 * handle is the account, and it survives code rotation.
 */
export function likerKeyFor(session: FeedLikeCaller): string {
  if (session.authMethod === "code" || session.authMethod === "passkey") {
    return `code:${(session.username ?? "").trim().toLowerCase()}`;
  }
  return session.address.trim().toLowerCase();
}

/** Short display form for a liker (never a full wallet in a title). */
export function shortLiker(session: FeedLikeCaller): string {
  if (session.authMethod === "code" || session.authMethod === "passkey") {
    const handle = (session.username ?? "").trim().toLowerCase();
    if (handle) return `@${handle}`;
  }
  const addr = session.address.trim();
  return addr.length > 14 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

/** A verified session, as the route hands it in (wallet, code, or passkey). */
export interface FeedLikeCaller {
  address: string;
  authMethod?: "wallet" | "code" | "passkey";
  /** Handle — code/passkey sessions only. */
  username?: string;
}

export type FeedLikeAuth =
  | {
      kind: "wallet";
      message: string;
      signature: string;
      /** Liker account id (0.0.x) — from the route's verified session. */
      likerAccount: string;
      /** Liker key (session address, lowercase) — from the verified session. */
      likerKey: string;
      /** Short display label for the notification actor. */
      actorLabel?: string;
    }
  | { kind: "session"; session: FeedLikeCaller };

export interface FeedLikeDeps {
  store?: KvStore;
  nowMs?: () => number;
  /** Origin likes must be addressed to. Defaults to requireAppOrigin(). */
  origin?: () => string | null;
  /** Mirror-node account-key lookup. */
  fetchAccountKey?: (accountId: string) => Promise<{ keyHex: string; keyType: string } | null>;
  /** Target existence (defaults to the real stores). */
  targetExists?: (target: string) => Promise<boolean>;
  /** Author wallet for a target, for the like notification. */
  resolveAuthorWallet?: (target: string) => Promise<string | null>;
  /** Like notifier (defaults to the inbox append). Tests inject a spy. */
  notifyLike?: (wallet: string, notif: SocialNotif) => Promise<void>;
}

function defaultDeps(deps: FeedLikeDeps): Required<
  Pick<
    FeedLikeDeps,
    "store" | "nowMs" | "origin" | "fetchAccountKey" | "targetExists" | "resolveAuthorWallet" | "notifyLike"
  >
> {
  const store = deps.store ?? getKvStore();
  return {
    store,
    nowMs: deps.nowMs ?? (() => Date.now()),
    origin: deps.origin ?? requireAppOrigin,
    fetchAccountKey: deps.fetchAccountKey ?? fetchHederaAccountKey,
    targetExists: deps.targetExists ?? ((target) => defaultTargetExists(target, store)),
    resolveAuthorWallet:
      deps.resolveAuthorWallet ?? ((target) => defaultResolveAuthorWallet(target, store)),
    notifyLike: deps.notifyLike ?? ((wallet, notif) => appendInbox(store, wallet, notif)),
  };
}

function sigFingerprint(signature: string): string {
  return createHash("sha256").update(signature.toLowerCase()).digest("hex");
}

function parseLikerList(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === "string");
  } catch {
    return [];
  }
}

/** Default target existence: the post / intro must be real (cheap KV reads). */
async function defaultTargetExists(target: string, store: KvStore): Promise<boolean> {
  const parsed = parseLikeTarget(target);
  if (!parsed) return false;
  try {
    if (parsed.kind === "feed-post") {
      return (await getFeedPostRecord(parsed.username ?? "", parsed.key, { store })) !== null;
    }
    if (parsed.kind === "intro") {
      return (await getIntroByHandle(parsed.key, store)) !== null;
    }
    // Guestbook: the target is a Town Hall wall-post seq (append-only
    // HCS — seqs are stable, and a like on a deleted entry creates an
    // orphan count nobody renders). The shape is already enforced by
    // the target regex; no HCS read per like — a flaky topic read must
    // never 503 the like itself.
    return true;
  } catch {
    return false;
  }
}

/**
 * Default author-wallet resolution for the like notification: the post
 * author's page owner, the intro's linked blockpage owner, or the
 * guestbook page's owner. Null when unresolvable — the like still
 * counts; the notification is best-effort.
 */
async function defaultResolveAuthorWallet(target: string, store: KvStore): Promise<string | null> {
  const parsed = parseLikeTarget(target);
  if (!parsed) return null;
  try {
    const registry = defaultRegistryPort();
    if (parsed.kind === "feed-post" || parsed.kind === "guestbook") {
      return await registry.resolveOwner(parsed.username ?? "");
    }
    const intro = await getIntroByHandle(parsed.key, store);
    if (!intro?.linked_blockpage) return null;
    return await registry.resolveOwner(intro.linked_blockpage);
  } catch {
    return null;
  }
}

/** Like count + whether this liker liked it (liker identities never leave). */
export async function getLikeState(
  target: string,
  likerKey: string | null,
  deps: FeedLikeDeps = {},
): Promise<{ target: string; count: number; likedByMe: boolean }> {
  const d = defaultDeps(deps);
  let likers: string[] = [];
  try {
    likers = parseLikerList(await d.store.get(feedLikesKey(target)));
  } catch {
    likers = [];
  }
  return {
    target,
    count: likers.length,
    likedByMe: likerKey !== null && likers.includes(likerKey),
  };
}

/** Counts for several targets at once (digest page attach). */
export async function getLikeCounts(
  targets: string[],
  likerKey: string | null,
  deps: FeedLikeDeps = {},
): Promise<Map<string, { count: number; likedByMe: boolean }>> {
  const out = new Map<string, { count: number; likedByMe: boolean }>();
  for (const target of targets) {
    out.set(target, await getLikeState(target, likerKey, deps));
  }
  return out;
}

/** Next like nonce for a liker (last used + 1, starting at 1). */
export async function getNextFeedLikeNonce(
  likerKey: string,
  deps: FeedLikeDeps = {},
): Promise<number> {
  const d = defaultDeps(deps);
  try {
    const raw = await d.store.get(feedLikeNonceKey(likerKey));
    const n = raw === null ? NaN : Number(raw);
    if (Number.isSafeInteger(n) && n >= 0) return n + 1;
  } catch {
    // Fall through to 1.
  }
  return 1;
}

export interface SubmitFeedLikeInput {
  target: string;
  action: "like" | "unlike";
  nonce: number;
  issuedAt: string;
  expiresAt: string;
  uri: string;
  /** How the caller proves they are the liker. */
  auth: FeedLikeAuth;
}

export type SubmitFeedLikeResult =
  | {
      ok: true;
      state: { target: string; count: number; likedByMe: boolean };
      replayed: boolean;
      nextNonce: number;
    }
  | { ok: false; error: string; code: string; status: number };

/**
 * Verify + apply a like/unlike. Steps, in order — each fails closed,
 * nothing is stored on any failure path:
 * 1. Shape: target, action, nonce.
 * 2. Rebuild the canonical message; the wallet path's submitted text
 *    must match it exactly. Semantic validation (app, origin,
 *    15-minute freshness).
 * 3. Target must exist for feed posts and intros (a like on a deleted
 *    post is a 404, not a count). Guestbook targets are shape-checked
 *    only — see defaultTargetExists for why no HCS read happens here.
 * 4. Authorization — wallet path: signature verified against the
 *    mirror-node key for the LIKER's session account (the liker needs
 *    no page — any signed-in wallet can like). Session path:
 *    code/passkey session only; a wallet session must sign.
 * 5. Nonce must be strictly greater than the liker's last used nonce
 *    (claimed atomically; the identical signature re-presented is an
 *    idempotent replay, not an error).
 * 6. Apply: like adds the liker key once (idempotent); unlike removes
 *    it. A NEW like notifies the author (`reaction` type, fail-soft).
 */
export async function submitFeedLike(
  input: SubmitFeedLikeInput,
  deps: FeedLikeDeps = {},
): Promise<SubmitFeedLikeResult> {
  const d = defaultDeps(deps);
  const nowMs = d.nowMs();
  const target = (input.target ?? "").trim();
  if (!isLikeTarget(target)) {
    return { ok: false, error: "bad like target", code: "bad-target", status: 400 };
  }
  const action = input.action;
  if (action !== "like" && action !== "unlike") {
    return { ok: false, error: "bad action", code: "bad-action", status: 400 };
  }
  if (!Number.isSafeInteger(input.nonce) || input.nonce < 1) {
    return { ok: false, error: "bad nonce", code: "bad-nonce", status: 400 };
  }

  const fields: FeedLikeMessageFields = {
    target,
    action,
    nonce: input.nonce,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
    uri: input.uri,
  };
  let rebuilt: string;
  try {
    rebuilt = buildFeedLikeMessage(fields);
  } catch {
    return { ok: false, error: "malformed like", code: "bad-message", status: 400 };
  }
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
  const parsed = parseFeedLikeMessage(rebuilt);
  if (!parsed) {
    return { ok: false, error: "unrecognized like message format", code: "bad-message", status: 400 };
  }
  const v = validateFeedLikeMessage(rebuilt, { nowMs, expectedOrigin: origin });
  if (!v.ok) {
    return { ok: false, error: v.reason ?? "invalid like message", code: "bad-message", status: 400 };
  }

  // 3. Target must exist.
  let exists: boolean;
  try {
    exists = await d.targetExists(target);
  } catch {
    return {
      ok: false,
      error: "could not confirm the liked post — try again in a moment",
      code: "store-unavailable",
      status: 503,
    };
  }
  if (!exists) {
    return { ok: false, error: "nothing to like here — it may have been deleted", code: "not-found", status: 404 };
  }

  // 4. Authorization.
  let likerKey: string;
  let signature: string | null = null;
  if (input.auth.kind === "wallet") {
    if (typeof input.auth.message !== "string" || input.auth.message !== rebuilt) {
      return {
        ok: false,
        error: "signed message does not match the like — rebuild it and sign again",
        code: "bad-message",
        status: 400,
      };
    }
    const sig = (input.auth.signature ?? "").trim().replace(/^0x/i, "").toLowerCase();
    if (!/^[0-9a-f]{128}$/.test(sig)) {
      return { ok: false, error: "malformed signature", code: "bad-signature", status: 400 };
    }
    // The liker is identified by the session the route verified — the
    // route passes it in as the auth's session. The wallet path still
    // needs the liker account to fetch the key for: the route supplies
    // it via `likerAccount` on the wallet auth.
    const likerAccount = input.auth.likerAccount;
    if (!likerAccount || !/^0\.0\.\d+$/.test(likerAccount)) {
      return { ok: false, error: "could not confirm the liker — try again", code: "bad-liker", status: 400 };
    }
    let key: { keyHex: string; keyType: string } | null;
    try {
      key = await d.fetchAccountKey(likerAccount);
    } catch {
      return {
        ok: false,
        error: "could not load the liker's public key — try again in a moment",
        code: "mirror-unavailable",
        status: 503,
      };
    }
    if (!key) {
      return {
        ok: false,
        error: "could not load the liker's public key — try again in a moment",
        code: "mirror-unavailable",
        status: 503,
      };
    }
    const keyType = (key.keyType ?? "").toUpperCase();
    if (keyType !== "ED25519" && keyType !== "ECDSA_SECP256K1" && keyType !== "ECDSA") {
      return {
        ok: false,
        error: `this wallet's key type (${key.keyType}) cannot sign likes — use an Ed25519 or ECDSA wallet`,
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
        error: "signature does not match the liker's wallet",
        code: "bad-signature",
        status: 401,
      };
    }
    signature = sig;
    likerKey = input.auth.likerKey;
  } else {
    const session = input.auth.session;
    if (session.authMethod !== "code" && session.authMethod !== "passkey") {
      return {
        ok: false,
        error: "wallet sessions must sign the like — sign the message and send it again",
        code: "must-sign",
        status: 401,
      };
    }
    if (!(session.username ?? "").trim()) {
      return { ok: false, error: "this sign-in has no page", code: "wrong-page", status: 403 };
    }
    likerKey = likerKeyFor(session);
  }

  // 5. Nonce monotonicity + atomic claim.
  let lastUsed = 0;
  try {
    const raw = await d.store.get(feedLikeNonceKey(likerKey));
    const n = raw === null ? NaN : Number(raw);
    if (Number.isSafeInteger(n) && n >= 0) lastUsed = n;
  } catch {
    lastUsed = 0;
  }
  if (input.nonce < lastUsed) {
    return {
      ok: false,
      error: "this like was already superseded — fetch a fresh like and sign again",
      code: "nonce-reused",
      status: 409,
    };
  }
  if (input.nonce === lastUsed && lastUsed > 0) {
    // Replay only when the stored state already reflects this exact
    // signature — otherwise the nonce is spent.
    const state = await getLikeState(target, likerKey, deps);
    const alreadyApplied =
      (action === "like" && state.likedByMe) || (action === "unlike" && !state.likedByMe);
    if (alreadyApplied && signature !== null) {
      return { ok: true, state, replayed: true, nextNonce: lastUsed + 1 };
    }
    if (alreadyApplied && input.auth.kind === "session") {
      return { ok: true, state, replayed: true, nextNonce: lastUsed + 1 };
    }
    return {
      ok: false,
      error: "this like nonce was already used — fetch a fresh like and sign again",
      code: "nonce-reused",
      status: 409,
    };
  }
  const claimKey = feedLikeNonceClaimKey(likerKey, input.nonce);
  let claimed: boolean;
  try {
    claimed = await d.store.setNx(
      claimKey,
      sigFingerprint(signature ?? `${likerKey}:${target}:${action}`),
      NONCE_CLAIM_TTL_MS,
    );
  } catch {
    return {
      ok: false,
      error: "like store unavailable — try again in a moment",
      code: "store-unavailable",
      status: 503,
    };
  }
  if (!claimed) {
    return {
      ok: false,
      error: "this like nonce was already used — fetch a fresh like and sign again",
      code: "nonce-reused",
      status: 409,
    };
  }

  // 6. Apply.
  let likers: string[];
  try {
    likers = parseLikerList(await d.store.get(feedLikesKey(target)));
  } catch {
    return {
      ok: false,
      error: "like store unavailable — try again in a moment",
      code: "store-unavailable",
      status: 503,
    };
  }
  const hadLiked = likers.includes(likerKey);
  if (action === "like" && !hadLiked) likers.push(likerKey);
  if (action === "unlike" && hadLiked) likers = likers.filter((k) => k !== likerKey);
  try {
    await d.store.set(feedLikesKey(target), JSON.stringify(likers), FEED_LIKES_TTL_MS);
    await d.store.set(feedLikeNonceKey(likerKey), String(input.nonce), NONCE_COUNTER_TTL_MS);
  } catch {
    return {
      ok: false,
      error: "like store unavailable — try again in a moment",
      code: "store-unavailable",
      status: 503,
    };
  }
  const state = { target, count: likers.length, likedByMe: likers.includes(likerKey) };

  // A NEW like notifies the author (`reaction` type, fail-soft — a
  // missed notification never fails the like). Re-likes and unlikes
  // never notify.
  if (action === "like" && !hadLiked) {
    try {
      const wallet = await d.resolveAuthorWallet(target);
      if (wallet) {
        const parsedTarget = parseLikeTarget(target);
        const actorLabel =
          input.auth.kind === "session"
            ? shortLiker(input.auth.session)
            : input.auth.actorLabel ?? "someone";
        const where =
          parsedTarget?.kind === "intro"
            ? `/intros/${encodeURIComponent(parsedTarget.key)}`
            : `/${parsedTarget?.username ?? ""}`;
        await d.notifyLike(wallet.toLowerCase(), {
          id: `reaction:${target}:${likerKey}`,
          type: "reaction",
          tsMs: nowMs,
          actor: actorLabel,
          title: "Someone liked your post",
          body: `${actorLabel} liked your ${parsedTarget?.kind === "intro" ? "intro" : parsedTarget?.kind === "guestbook" ? "guestbook entry" : "post"}`,
          url: where,
        });
      }
    } catch {
      // Best-effort only.
    }
  }

  return { ok: true, state, replayed: false, nextNonce: input.nonce + 1 };
}
