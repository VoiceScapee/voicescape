/**
 * Feed likes — client-safe helpers (browser sign/submit + read).
 *
 * The server module (lib/server/feed-likes.ts) owns verification,
 * storage, and the count. This module owns what the browser needs:
 * the sign call for wallet sessions (code/passkey sessions like
 * without signing — the session authorizes the like) and the
 * like/unlike + count reads. Only the count is ever served — liker
 * identities are never listed.
 */

import type { DAppConnector } from "@hashgraph/hedera-wallet-connect";
import {
  buildFeedLikeMessage,
  FEED_LIKE_WINDOW_MS,
  type FeedLikeMessageFields,
} from "./feed-like-message";
import {
  bytesToHex,
  decodeSignatureMap,
  SIGN_MESSAGE_TIMEOUT_MS,
  SignedUpdateSignTimeoutError,
  SignedUpdateSignUnavailableError,
} from "./signed-page-updates";

export { FEED_LIKE_WINDOW_MS };
export { isLikeTarget, parseLikeTarget } from "./feed-like-message";

/* ------------------------------------------------------------------ */
/* Signing (wallet path — mirrors lib/signed-page-updates.ts)          */
/* ------------------------------------------------------------------ */

export interface SignFeedLikeArgs {
  connector: DAppConnector;
  /** Liker account id, e.g. "0.0.12345". */
  signerAccountId: string;
  fields: FeedLikeMessageFields;
  timeoutMs?: number;
}

/**
 * Build the like message and ask the wallet to sign it. Returns the
 * exact message text + the hex signature. Throws
 * SignedUpdateSignUnavailableError when the wallet has no signMessage
 * support, SignedUpdateSignTimeoutError when the prompt never answers,
 * and the wallet's own error when the user rejects.
 */
export async function signFeedLikeMessage(args: SignFeedLikeArgs): Promise<{
  message: string;
  signatureHex: string;
}> {
  const { connector, signerAccountId } = args;
  const message = buildFeedLikeMessage(args.fields);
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

export interface LikeSubmitBody {
  target: string;
  action: "like" | "unlike";
  nonce: number;
  issuedAt: string;
  expiresAt: string;
  uri: string;
  /** Exact message text the wallet signed (wallet path only). */
  message?: string;
  /** Hex signature (wallet path only). */
  signature?: string;
}

export interface LikeState {
  target: string;
  count: number;
  likedByMe: boolean;
  /** The nonce the caller signs the next like/unlike with (1 when anonymous). */
  nextNonce: number;
}

export interface LikeSubmitResponse {
  ok: boolean;
  state?: LikeState;
  nextNonce?: number;
  error?: string;
  code?: string;
}

/** Like or unlike a target (the session header carries the caller). */
export async function submitLike(
  body: LikeSubmitBody,
  headers: Record<string, string> = {},
): Promise<LikeSubmitResponse> {
  const res = await fetch("/api/feed/likes", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as LikeSubmitResponse | null;
  if (!res.ok) {
    return { ok: false, error: data?.error ?? `like failed (${res.status})`, code: data?.code };
  }
  return { ok: true, ...(data ?? {}) };
}

/** Public like count for a target (+ whether the caller liked it). */
export async function fetchLikeState(
  target: string,
  headers: Record<string, string> = {},
): Promise<LikeState> {
  const res = await fetch(`/api/feed/likes?target=${encodeURIComponent(target)}`, {
    headers: { accept: "application/json", ...headers },
    cache: "no-store",
  });
  const data = (await res.json().catch(() => null)) as LikeState | null;
  if (!res.ok || !data || typeof data.count !== "number") {
    return { target, count: 0, likedByMe: false, nextNonce: 1 };
  }
  return {
    target,
    count: data.count,
    likedByMe: data.likedByMe === true,
    nextNonce: typeof data.nextNonce === "number" ? data.nextNonce : 1,
  };
}
