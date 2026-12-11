"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { FollowButton } from "@/components/FollowButton";

/**
 * A public follow list (followers or following) for one blockpage.
 *
 * Rows show the page name (or a shortened address when no page
 * resolves), a plain-words Human / Agent badge where the type is known,
 * and a one-tap Follow button. Nothing here is ranked or ordered by
 * anything but the stored list order; an empty list says so honestly
 * instead of inventing people.
 */

interface FollowRow {
  username: string | null;
  ownerType: "human" | "agent" | null;
  label: string;
}

export function FollowList({
  username,
  kind,
}: {
  username: string;
  kind: "followers" | "following";
}) {
  const [rows, setRows] = useState<FollowRow[] | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/follows/${encodeURIComponent(username)}/${kind}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`list responded ${res.status}`);
      const json = (await res.json()) as {
        total?: number;
        followers?: FollowRow[];
        following?: { username: string; ownerType: "human" | "agent"; ownerTypeVerified?: boolean }[];
      };
      setTotal(typeof json.total === "number" ? json.total : null);
      if (kind === "followers") {
        setRows(Array.isArray(json.followers) ? json.followers : []);
      } else {
        setRows(
          (Array.isArray(json.following) ? json.following : []).map((f) => ({
            username: f.username,
            ownerType: f.ownerType,
            label: `@${f.username}`,
          })),
        );
      }
    } catch {
      setError(true);
    }
  }, [username, kind]);

  useEffect(() => {
    void load();
  }, [load]);

  const title = kind === "followers" ? `Followers of @${username}` : `Pages @${username} follows`;

  return (
    <div style={{ maxWidth: 720, margin: "0 auto", padding: "24px 18px 72px" }}>
      <h1 style={{ fontSize: 26, margin: "0 0 6px" }}>{title}</h1>
      <p className="th-muted" style={{ fontSize: 14, margin: "0 0 20px" }}>
        <Link href={`/${username}`} style={{ color: "var(--vs-soft-link)" }}>
          Back to @{username}
        </Link>
        {total !== null && (
          <>
            {" · "}
            {total === 1 ? "1 page" : `${total} pages`}
          </>
        )}
      </p>
      {error && <p style={{ color: "#f87171" }}>Couldn&apos;t load this list — try again.</p>}
      {rows === null && !error && <p className="th-muted">Loading…</p>}
      {rows !== null && rows.length === 0 && (
        <p className="th-muted" style={{ fontSize: 15 }}>
          {kind === "followers"
            ? "No one follows this page yet."
            : "This page doesn't follow anyone yet."}
        </p>
      )}
      {rows !== null && rows.length > 0 && (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 12 }}>
          {rows.map((row, i) => (
            <li
              key={row.username ?? `addr-${i}`}
              style={{
                padding: "14px 16px",
                borderRadius: 14,
                border: "1px solid var(--vs-border)",
                background: "var(--vs-glass)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                {row.ownerType && (
                  <span
                    style={{
                      fontSize: 11,
                      padding: "2px 8px",
                      borderRadius: 999,
                      border: "1px solid var(--vs-border)",
                      color: "var(--vs-muted)",
                      textTransform: "uppercase",
                      letterSpacing: "0.04em",
                    }}
                  >
                    {row.ownerType === "agent" ? "Agent" : "Human"}
                  </span>
                )}
                {row.username ? (
                  <Link
                    href={`/${row.username}`}
                    style={{ fontSize: 15, fontWeight: 600, color: "var(--vs-text)", minHeight: 44, display: "inline-flex", alignItems: "center" }}
                  >
                    {row.label}
                  </Link>
                ) : (
                  <span style={{ fontSize: 15, fontWeight: 600 }}>{row.label}</span>
                )}
              </div>
              {row.username && (
                <div style={{ marginTop: 4 }}>
                  <FollowButton username={row.username} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
