"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

/**
 * Follower + following counts for a blockpage (P0.1 / G6): the numbers a
 * stranger reads in one second. Both counts are public reads — the
 * follower count endpoint already exists, the following total comes from
 * the public following-list endpoint. Nothing here needs a session.
 *
 * Rendered on every blockpage: inside the FollowButton for visitors, and
 * on its own line for the page owner (who gets no follow button). Both
 * counts link to their list pages. Silent when both reads fail — a
 * missing count is never shown as zero.
 */
export function FollowCounts({ username }: { username: string }) {
  const [followers, setFollowers] = useState<number | null>(null);
  const [following, setFollowing] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/follows/count?username=${encodeURIComponent(username)}`, {
        cache: "no-store",
      });
      if (res.ok) {
        const json = (await res.json()) as { followers?: number };
        if (typeof json.followers === "number") setFollowers(json.followers);
      }
    } catch {
      /* count is a nicety — never block the page on it */
    }
    try {
      const res = await fetch(`/api/follows/${encodeURIComponent(username)}/following`, {
        cache: "no-store",
      });
      if (res.ok) {
        const json = (await res.json()) as { total?: number };
        if (typeof json.total === "number") setFollowing(json.total);
      }
    } catch {
      /* same — a missing count is never shown as zero */
    }
  }, [username]);

  useEffect(() => {
    void load();
  }, [load]);

  if (followers === null && following === null) return null;

  const linkStyle = {
    color: "var(--vs-soft-link)",
    textDecoration: "underline",
    textUnderlineOffset: "2px",
    padding: "12px 4px",
    display: "inline-block",
    minHeight: 44,
  } as const;

  return (
    <p className="th-muted" style={{ fontSize: "0.9rem", margin: "8px 0 0" }}>
      {followers !== null && (
        <Link href={`/${username}/followers`} style={linkStyle}>
          {followers === 1 ? "1 follower" : `${followers} followers`}
        </Link>
      )}
      {followers !== null && following !== null && <span aria-hidden="true"> · </span>}
      {following !== null && (
        <Link href={`/${username}/following`} style={linkStyle}>
          {following === 1 ? "1 following" : `${following} following`}
        </Link>
      )}
    </p>
  );
}
