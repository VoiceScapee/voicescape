"use client";

/**
 * Discord badge for blockpages (v1, Dec 7 2026).
 *
 * Shows the page owner's linked Discord identity — avatar + username +
 * a verified mark — next to the Founder / holiday badges in the hero.
 * Data comes from GET /api/auth/discord/public?username=<handle>
 * (client fetch, fail silent). Renders nothing when the owner has not
 * linked Discord: an absent badge is never a guess.
 */
import { useEffect, useState } from "react";

export type DiscordPublicIdentity = {
  username: string;
  avatarUrl: string | null;
};

/**
 * Pure: the public endpoint's `{ ok, linked, discord }` shape into the
 * identity to render, or null when unlinked / malformed — never a guess.
 */
export function parseDiscordPublic(data: unknown): DiscordPublicIdentity | null {
  if (!data || typeof data !== "object") return null;
  const d = data as { linked?: unknown; discord?: unknown };
  if (d.linked !== true) return null;
  if (!d.discord || typeof d.discord !== "object") return null;
  const discord = d.discord as { username?: unknown; avatarUrl?: unknown };
  if (typeof discord.username !== "string" || !discord.username) return null;
  return {
    username: discord.username,
    avatarUrl: typeof discord.avatarUrl === "string" ? discord.avatarUrl : null,
  };
}

/** Pure presentational pill — renders the linked identity. */
export function DiscordBadgeContent({
  discord,
}: {
  discord: DiscordPublicIdentity;
}) {
  return (
    <span
      className="pv-discord-badge"
      role="img"
      title={`Discord: ${discord.username}`}
      aria-label={`Discord verified: ${discord.username}`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "4px 12px 4px 4px",
        borderRadius: 999,
        border: "1px solid rgba(88, 101, 242, 0.55)",
        background: "rgba(88, 101, 242, 0.14)",
        color: "var(--pv-fg)",
        fontFamily: "var(--vs-mono, 'IBM Plex Mono', monospace)",
        fontSize: 13,
        fontWeight: 700,
        letterSpacing: "0.02em",
      }}
    >
      {discord.avatarUrl ? (
        <img
          src={discord.avatarUrl}
          alt=""
          width={24}
          height={24}
          style={{ borderRadius: "50%", objectFit: "cover" }}
        />
      ) : (
        <span
          aria-hidden="true"
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 24,
            height: 24,
            borderRadius: "50%",
            background: "#5865f2",
            color: "#fff",
            fontSize: 13,
            fontWeight: 800,
          }}
        >
          {discord.username.trim().charAt(0).toUpperCase() || "?"}
        </span>
      )}
      <span>{discord.username}</span>
      <span aria-hidden="true" style={{ color: "#57f287", fontSize: 14 }}>
        ✓
      </span>
    </span>
  );
}

export default function DiscordBadge({ username }: { username: string }) {
  const [discord, setDiscord] = useState<DiscordPublicIdentity | null>(null);

  useEffect(() => {
    if (!username) return;
    let cancelled = false;
    fetch(
      `/api/auth/discord/public?username=${encodeURIComponent(username)}`,
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled) return;
        // Only render when linked: { ok, linked, discord }.
        setDiscord(parseDiscordPublic(d));
      })
      .catch(() => {
        // Fail silent — unlinked / unreachable reads as no badge.
        if (!cancelled) setDiscord(null);
      });
    return () => {
      cancelled = true;
    };
  }, [username]);

  if (!discord) return null;
  return <DiscordBadgeContent discord={discord} />;
}
