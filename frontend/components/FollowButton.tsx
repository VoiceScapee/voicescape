"use client";

import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { useSession } from "@/lib/session";
import { WalletConnect } from "@/components/WalletConnect";
import { FollowCounts } from "@/components/FollowCounts";

/**
 * Follow / Following toggle for blockpages (public, non-owner view).
 *
 * - Requires a signed-in wallet: tapping Follow while signed out expands a
 *   real wallet connect prompt (the proven WalletConnect widget); the
 *   follow itself is always wallet-signed via x-vs-session.
 * - Follower + following counts are public (FollowCounts: the count
 *   endpoint + the public following-list total); the per-wallet following
 *   list stays private (session-gated GET /api/follows).
 * - Mutual-follow signal: when the page follows the viewer back, the
 *   button says so in plain words ("You follow each other" / "Follows
 *   you") — never color alone.
 */
export function FollowButton({ username }: { username: string }) {
  const { t } = useLanguage();
  const { isAuthenticated, authHeader } = useSession();
  const [following, setFollowing] = useState<boolean | null>(null);
  const [mutual, setMutual] = useState<{ youFollowThem: boolean; theyFollowYou: boolean; mutual: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showConnect, setShowConnect] = useState(false);
  // Bumps after a toggle so the public counts re-read.
  const [countRefresh, setCountRefresh] = useState(0);

  const load = useCallback(async () => {
    // Button state is private to the wallet — needs the session.
    if (!isAuthenticated) {
      setFollowing(null);
      setMutual(null);
      return;
    }
    try {
      const res = await fetch("/api/follows", {
        headers: { ...authHeader() },
        cache: "no-store",
      });
      if (res.ok) {
        const json = (await res.json()) as { following?: string[] };
        setFollowing(Array.isArray(json.following) && json.following.includes(username));
      }
    } catch {
      /* leave state unknown rather than lie about it */
    }
    try {
      const mRes = await fetch(`/api/follows/mutual?username=${encodeURIComponent(username)}`, {
        headers: { ...authHeader() },
        cache: "no-store",
      });
      if (mRes.ok) {
        const mJson = (await mRes.json()) as {
          youFollowThem?: boolean;
          theyFollowYou?: boolean;
          mutual?: boolean;
        };
        if (typeof mJson.theyFollowYou === "boolean") {
          setMutual({
            youFollowThem: mJson.youFollowThem === true,
            theyFollowYou: mJson.theyFollowYou,
            mutual: mJson.mutual === true,
          });
        }
      }
    } catch {
      /* the mutual line is a nicety — the button still works without it */
    }
  }, [username, isAuthenticated, authHeader]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = useCallback(async () => {
    if (!isAuthenticated) {
      setShowConnect((v) => !v);
      return;
    }
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/follows", {
        method: following ? "DELETE" : "POST",
        headers: { "content-type": "application/json", ...authHeader() },
        body: JSON.stringify({ username }),
      });
      const json = (await res.json()) as { following?: string[]; error?: string };
      if (!res.ok) throw new Error(json.error || `server responded ${res.status}`);
      setFollowing(Array.isArray(json.following) && json.following.includes(username));
      setShowConnect(false);
      // Refresh the public counts + the mutual signal after the change.
      setCountRefresh((v) => v + 1);
      void load();
    } catch {
      setError(t("follow.error"));
    } finally {
      setBusy(false);
    }
  }, [isAuthenticated, busy, following, authHeader, username, t, load]);

  const mutualLine =
    mutual?.theyFollowYou && mutual.mutual
      ? "You follow each other"
      : mutual?.theyFollowYou
        ? "Follows you"
        : null;

  return (
    <div style={{ margin: "14px 0" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <button
          onClick={() => void toggle()}
          disabled={busy}
          className={following ? "vs-btn vs-btn-ghost" : "vs-btn vs-btn-primary"}
          /* 44px tap target (was ~37px). */
          style={{ padding: "12px 22px", fontSize: 14 }}
          aria-pressed={following === true}
        >
          {busy ? "…" : following ? `✓ ${t("follow.following")}` : t("follow.follow")}
        </button>
      </div>
      <FollowCounts key={countRefresh} username={username} />
      {mutualLine && (
        <p className="th-muted" style={{ fontSize: "0.9rem", margin: "4px 0 0" }}>
          {mutualLine}
        </p>
      )}
      {error && (
        <p style={{ color: "#f87171", fontSize: 13, margin: "8px 0 0" }} role="alert">
          {error}
        </p>
      )}
      {!isAuthenticated && showConnect && (
        <div
          style={{
            marginTop: 10,
            padding: 12,
            borderRadius: 12,
            border: "1px solid var(--vs-border)",
            background: "var(--vs-glass)",
          }}
        >
          <p className="th-muted" style={{ fontSize: "0.9rem", margin: "0 0 10px" }}>
            {t("follow.signInPrompt")}
          </p>
          <WalletConnect />
        </div>
      )}
    </div>
  );
}
