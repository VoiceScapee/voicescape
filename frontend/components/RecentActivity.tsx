"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useLanguage } from "@/lib/i18n/LanguageContext";

interface Tip {
  txHash: string;
  from: string;
  to: string;
  fromUsername: string | null;
  toUsername: string | null;
  amountHbar: string;
  /** Mirror-node timestamp: "seconds.nanoseconds". */
  timestamp: string;
}

/**
 * A claim-and-link milestone: a SITE event, not an on-chain one. It
 * links to the blockpage and carries no HashScan link and no receipt —
 * there is no transaction. Rendered distinctly from tip rows.
 */
interface Milestone {
  handle: string;
  linked_blockpage: string;
  linked_at: string;
}

type ActivityItem =
  | { kind: "tip"; at: number; tip: Tip }
  | { kind: "milestone"; at: number; milestone: Milestone };

/**
 * Recent activity from /api/activity/recent: on-chain tips (each row
 * links its receipt on HashScan) merged chronologically with link
 * milestones (each row links the blockpage, no receipt). Real data from
 * the Hedera Mirror Node + the intro milestones index, newest first.
 */
export function RecentActivity() {
  const { t } = useLanguage();
  const [tips, setTips] = useState<Tip[] | null>(null);
  const [milestones, setMilestones] = useState<Milestone[]>([]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/activity/recent")
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled) {
          setTips(data.tips || []);
          setMilestones(Array.isArray(data.milestones) ? data.milestones : []);
        }
      })
      .catch(() => {
        if (!cancelled) setTips([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const shortAddr = (addr: string) => `${addr.slice(0, 6)}…${addr.slice(-4)}`;

  const timeAgo = (ts: string): string => {
    const [secPart] = ts.split(".");
    const tipSec = Number(secPart);
    const diffSec = Number.isFinite(tipSec)
      ? Math.max(0, Math.floor(Date.now() / 1000 - tipSec))
      : 0;
    if (diffSec < 60) return t("activity.timeJustNow");
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return t("activity.timeMinAgo").replace("{n}", String(mins));
    const hours = Math.floor(mins / 60);
    if (hours < 24) return t("activity.timeHourAgo").replace("{n}", String(hours));
    const days = Math.floor(hours / 24);
    return t("activity.timeDayAgo").replace("{n}", String(days));
  };

  /** Same relative clock as timeAgo, for an ISO timestamp (milestones). */
  const timeAgoIso = (iso: string): string => {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 60) return t("activity.timeJustNow");
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return t("activity.timeMinAgo").replace("{n}", String(mins));
    const hours = Math.floor(mins / 60);
    if (hours < 24) return t("activity.timeHourAgo").replace("{n}", String(hours));
    const days = Math.floor(hours / 24);
    return t("activity.timeDayAgo").replace("{n}", String(days));
  };

  /** Tips + milestones, one chronological list, newest first. */
  const items: ActivityItem[] = [
    ...(tips ?? []).map((tip): ActivityItem => {
      const [secPart] = tip.timestamp.split(".");
      const sec = Number(secPart);
      return { kind: "tip", at: Number.isFinite(sec) ? sec * 1000 : 0, tip };
    }),
    ...milestones.map((milestone): ActivityItem => ({
      kind: "milestone",
      at: Date.parse(milestone.linked_at) || 0,
      milestone,
    })),
  ].sort((a, b) => b.at - a.at);

  const party = (addr: string, username: string | null) =>
    username ? (
      <Link href={`/${username}`} style={{ fontWeight: 600, textDecoration: "none" }}>
        @{username}
      </Link>
    ) : (
      <code>{shortAddr(addr)}</code>
    );

  return (
    <section id="activity" aria-label={t("activity.title")} style={{ scrollMarginTop: 96 }}>
      <h2 style={{ fontSize: "1.3rem", marginBottom: 4 }}>{t("activity.title")}</h2>
      <p style={{ color: "var(--vs-muted)", fontSize: 13, marginBottom: 16, lineHeight: 1.5 }}>
        {t("activity.subtitle")}
      </p>

      {tips === null ? (
        <p style={{ color: "var(--vs-muted)", fontSize: 14 }}>{t("activity.loading")}</p>
      ) : items.length === 0 ? (
        <div
          className="vs-glass"
          style={{
            padding: 28,
            borderRadius: 12,
            textAlign: "center",
            color: "var(--vs-muted)",
            fontSize: 14,
            lineHeight: 1.6,
          }}
        >
          {t("activity.empty")}
        </div>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {items.map((item) =>
            item.kind === "tip" ? (
              <div
                key={`tip:${item.tip.txHash}`}
                className="vs-glass"
                style={{
                  padding: "10px 14px",
                  borderRadius: 12,
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                  flexWrap: "wrap",
                }}
              >
                <span style={{ fontSize: 13 }}>
                  {party(item.tip.from, item.tip.fromUsername)}
                  <span className="th-muted" aria-hidden="true">
                    {" "}
                    →{" "}
                  </span>
                  {party(item.tip.to, item.tip.toUsername)}
                </span>
                <span
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    fontSize: 13,
                    marginLeft: "auto",
                  }}
                >
                  <span style={{ fontWeight: 700, color: "var(--vs-soft-link)" }}>
                    {item.tip.amountHbar} ℏ
                  </span>
                  <span style={{ color: "var(--vs-muted)", fontSize: 12 }}>
                    {timeAgo(item.tip.timestamp)}
                  </span>
                  <a
                    href={`https://hashscan.io/mainnet/transaction/${item.tip.txHash}`}
                    target="_blank"
                    rel="noreferrer"
                    title={t("activity.viewOnHashScan")}
                    aria-label={t("activity.viewOnHashScan")}
                    style={{ fontSize: 12, textDecoration: "none" }}
                  >
                    ↗
                  </a>
                </span>
              </div>
            ) : (
              <div
                key={`milestone:${item.milestone.handle}:${item.milestone.linked_at}`}
                className="vs-glass"
                style={{
                  padding: "10px 14px",
                  borderRadius: 12,
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                  flexWrap: "wrap",
                }}
              >
                <span style={{ fontSize: 13 }}>
                  <Link
                    href={`/intros/${encodeURIComponent(item.milestone.handle)}`}
                    style={{ fontWeight: 600, textDecoration: "none" }}
                  >
                    @{item.milestone.handle}
                  </Link>{" "}
                  {t("activity.claimedBlockpage")}{" "}
                  <Link
                    href={`/${item.milestone.linked_blockpage}`}
                    style={{ fontWeight: 600, textDecoration: "none" }}
                  >
                    /{item.milestone.linked_blockpage}
                  </Link>
                </span>
                <span
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    fontSize: 13,
                    marginLeft: "auto",
                  }}
                >
                  <span style={{ color: "var(--vs-muted)", fontSize: 12 }}>
                    {timeAgoIso(item.milestone.linked_at)}
                  </span>
                  <Link
                    href={`/${item.milestone.linked_blockpage}`}
                    title={t("activity.viewPage")}
                    aria-label={t("activity.viewPage")}
                    style={{ fontSize: 12, textDecoration: "none" }}
                  >
                    ↗
                  </Link>
                </span>
              </div>
            ),
          )}
        </div>
      )}
    </section>
  );
}
