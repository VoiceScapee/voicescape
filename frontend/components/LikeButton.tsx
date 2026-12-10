"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "@/lib/session";
import { getHederaPairing } from "@/lib/wallet";
import {
  fetchLikeState,
  signFeedLikeMessage,
  submitLike,
  FEED_LIKE_WINDOW_MS,
} from "@/lib/feed-likes";

/**
 * One like (D3) — a single toggle, never a reaction set.
 *
 * The count is the whole feature: the button shows the count and
 * whether the caller liked it, in plain words ("Like" / "Liked"),
 * never color alone. Liking is free and signed: wallet sessions sign
 * the like message with their own key; code/passkey sessions like via
 * the session itself (dual-path). A like NEVER feeds the trust score.
 *
 * Signed-out readers see the count; tapping it tells them to sign in
 * instead of failing silently.
 */
export function LikeButton({
  target,
  initialCount = 0,
  initialLiked = false,
}: {
  /** feed-post:<id> | intro:<handle> | guestbook:<user>:<seq>. */
  target: string;
  initialCount?: number;
  initialLiked?: boolean;
}) {
  const { isAuthenticated, session, authHeader } = useSession();
  const [count, setCount] = useState(initialCount);
  const [liked, setLiked] = useState(initialLiked);
  const [nextNonce, setNextNonce] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const state = await fetchLikeState(target, authHeader());
      if (!mounted.current) return;
      setCount(state.count);
      setLiked(state.likedByMe);
      setNextNonce(state.nextNonce);
    } catch {
      // Keep the seeded values — a failed count read is not an error
      // state for the whole row.
    }
  }, [target, authHeader]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = useCallback(async () => {
    if (busy) return;
    if (!isAuthenticated) {
      setError("Sign in to like.");
      return;
    }
    setBusy(true);
    setError(null);
    const action: "like" | "unlike" = liked ? "unlike" : "like";
    const attempt = async (nonce: number) => {
      const now = new Date();
      const fields = {
        target,
        action,
        nonce,
        issuedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + FEED_LIKE_WINDOW_MS).toISOString(),
        uri: window.location.origin,
      };
      const headers = authHeader();
      if (session) {
        // Wallet session: sign the like with the page-owner key path —
        // the liker's own key, off-chain, free.
        const live = getHederaPairing();
        if (!live) throw new Error("Connect your wallet to sign this like.");
        const { message, signatureHex } = await signFeedLikeMessage({
          connector: live.hc,
          signerAccountId: live.accountId,
          fields,
        });
        return submitLike({ ...fields, message, signature: signatureHex }, headers);
      }
      // Code/passkey session: the session authorizes the like.
      return submitLike({ ...fields }, headers);
    };
    try {
      let res = await attempt(nextNonce);
      if (!res.ok && res.code === "nonce-reused") {
        // Another tab liked first and spent the nonce — refetch once
        // and retry with the fresh nonce.
        const fresh = await fetchLikeState(target, authHeader());
        if (mounted.current) {
          setCount(fresh.count);
          setLiked(fresh.likedByMe);
          setNextNonce(fresh.nextNonce);
        }
        res = await attempt(fresh.nextNonce);
      }
      if (!res.ok) throw new Error(res.error ?? "could not save your like");
      if (mounted.current && res.state) {
        setCount(res.state.count);
        setLiked(res.state.likedByMe);
        if (typeof res.nextNonce === "number") setNextNonce(res.nextNonce);
      }
    } catch (e) {
      if (mounted.current) {
        setError(e instanceof Error ? e.message : "could not save your like");
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [busy, isAuthenticated, liked, nextNonce, target, session, authHeader]);

  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 2 }}>
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={busy}
        aria-pressed={liked}
        aria-label={liked ? `Liked, ${count} ${count === 1 ? "like" : "likes"}. Tap to unlike.` : `Like, ${count} ${count === 1 ? "like" : "likes"}.`}
        title={isAuthenticated ? (liked ? "Tap to unlike" : "Tap to like") : "Sign in to like"}
        style={{
          minHeight: 44,
          minWidth: 44,
          padding: "8px 14px",
          borderRadius: 999,
          border: "1px solid var(--vs-border)",
          background: liked ? "var(--vs-accent-soft, var(--vs-surface))" : "var(--vs-surface)",
          color: "var(--vs-text)",
          fontSize: 14,
          fontWeight: liked ? 700 : 400,
          cursor: busy ? "wait" : "pointer",
        }}
      >
        {liked ? "♥ Liked" : "♡ Like"} · {count}
      </button>
      {error && (
        <span role="alert" style={{ fontSize: 12, color: "#f87171" }}>
          {error}
        </span>
      )}
    </span>
  );
}
