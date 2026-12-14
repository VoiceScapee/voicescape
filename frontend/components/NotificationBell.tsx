"use client";

import { useState } from "react";
import { DigestCard } from "./DigestCard";
import type { NotifType } from "@/lib/notify-types";
import {
  toEvmAddress,
  useUnreadNotifications,
  type UnreadNotification,
} from "@/lib/useUnreadNotifications";

type TipNotification = {
  type?: "tip";
  txId: string;
  from: string;
  amountHbar: string;
  timestamp: string;
};

type SocialNotification = {
  type: Exclude<NotifType, "tip">;
  id: string;
  tsMs: number;
  actor: string;
  title: string;
  body: string;
  url: string;
};

const TYPE_META: Record<Exclude<NotifType, "tip">, { icon: string }> = {
  reply: { icon: "💬" },
  mention: { icon: "@" },
  follow: { icon: "➕" },
  sale: { icon: "🛒" },
  reaction: { icon: "♥" },
  repost: { icon: "↻" },
};

/**
 * Bell icon showing unread notifications.
 * The unread count + list now come from useUnreadNotifications — the
 * same live source as the nav More-sheet badge (C3) — so the bell and
 * the badge can never disagree. Polls /api/notifications for the
 * connected wallet: TipSent events plus social events (replies,
 * mentions, follows, marketplace sales). Unread state tracked in
 * localStorage by latest seen timestamp (epoch ms). A "While you were
 * away" digest card renders at the top of the dropdown.
 */
export function NotificationBell({ address }: { address: string }) {
  // Normalize to EVM format (0x...) for the API
  const evmAddress = toEvmAddress(address);
  const { unread, notifications, markSeen } = useUnreadNotifications(address);

  const [open, setOpen] = useState(false);
  // Phase 4 filters: client-side over the existing inbox — no new reads.
  const [filter, setFilter] = useState<"all" | "tips" | "social">("all");

  if (!evmAddress) return null;

  const markRead = () => {
    markSeen();
    setOpen(!open);
  };

  const shortAddr = (addr: string) => `${addr.slice(0, 6)}…${addr.slice(-4)}`;

  const renderRow = (n: UnreadNotification) => {
    const type = ((n as SocialNotification).type ?? "tip") as NotifType;
    if (type === "tip") {
      const t = n as TipNotification;
      return (
        <a
          key={t.txId}
          href={`https://hashscan.io/mainnet/transaction/${t.txId}`}
          target="_blank"
          rel="noreferrer"
          style={{
            display: "block",
            padding: "12px 16px",
            minHeight: 44,
            boxSizing: "border-box",
            borderBottom: "1px solid var(--vs-border)",
            // Receipt items carry the violet proof border (Phase 4).
            borderLeft: "3px solid var(--vs-accent)",
            textDecoration: "none",
            color: "inherit",
            fontSize: 13,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span>
              <span style={{ marginRight: 6 }}>💸</span>
              <code>{shortAddr(t.from)}</code>
            </span>
            <span style={{ fontWeight: 600, color: "var(--vs-soft-link)" }}>
              {t.amountHbar} ℏ
            </span>
          </div>
        </a>
      );
    }
    const s = n as SocialNotification;
    return (
      <a
        key={s.id}
        href={s.url}
        style={{
          display: "block",
          padding: "10px 16px",
          borderBottom: "1px solid var(--vs-border)",
          textDecoration: "none",
          color: "inherit",
          fontSize: 13,
        }}
      >
        <div style={{ fontWeight: 600, marginBottom: 2 }}>
          <span style={{ marginRight: 6 }}>{TYPE_META[s.type].icon}</span>
          {s.title}
        </div>
        <div style={{ color: "var(--vs-muted)" }}>{s.body}</div>
      </a>
    );
  };

  return (
    <div style={{ position: "relative" }}>
      <button
        onClick={markRead}
        aria-label="Notifications"
        style={{
          background: "var(--vs-glass)",
          border: "1px solid var(--vs-border)",
          borderRadius: 999,
          minHeight: 44,
          minWidth: 44,
          padding: "6px 10px",
          fontSize: 16,
          cursor: "pointer",
          color: "var(--vs-text)",
          position: "relative",
        }}
      >
        🔔
        {unread > 0 && (
          <span
            style={{
              position: "absolute",
              top: -4,
              right: -4,
              background: "#ef4444",
              color: "white",
              borderRadius: 999,
              fontSize: 10,
              minWidth: 18,
              height: 18,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontWeight: 700,
            }}
          >
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          style={{
            position: "absolute",
            top: "100%",
            right: 0,
            marginTop: 8,
            width: "min(340px, calc(100vw - 32px))",
            maxHeight: 480,
            overflowY: "auto",
            background: "var(--vs-bg)",
            border: "1px solid var(--vs-border)",
            borderRadius: 12,
            zIndex: 100,
            boxShadow: "0 8px 32px rgba(0,0,0,0.4)",
          }}
        >
          <DigestCard address={evmAddress} />
          <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--vs-border)", fontWeight: 600, fontSize: 14 }}>
            Notifications
          </div>
          <div role="group" aria-label="Notification filters" style={{ display: "flex", gap: 8, padding: "10px 16px", borderBottom: "1px solid var(--vs-border)", flexWrap: "wrap" }}>
            {(["all", "tips", "social"] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                aria-pressed={filter === f}
                style={{
                  minHeight: 44,
                  padding: "10px 14px",
                  borderRadius: 999,
                  border: "1px solid var(--vs-border)",
                  background: filter === f ? "var(--vs-accent-soft)" : "var(--vs-surface)",
                  color: "var(--vs-text)",
                  fontSize: 13,
                  fontWeight: filter === f ? 700 : 500,
                  cursor: "pointer",
                  textTransform: "capitalize",
                }}
              >
                {f === "all" ? "All" : f === "tips" ? "Tips & receipts" : "Social"}
              </button>
            ))}
          </div>
          {(() => {
            const visible = notifications.filter((n) => {
              const isTip = ((n as { type?: string }).type ?? "tip") === "tip";
              return filter === "all" || (filter === "tips" ? isTip : !isTip);
            });
            return visible.length === 0 ? (
              <div style={{ padding: 16, fontSize: 13, color: "var(--vs-muted)", textAlign: "center" }}>
                {notifications.length === 0
                  ? "Nothing yet — tips, replies, mentions, follows and sales will show up here"
                  : "Nothing in this filter yet."}
              </div>
            ) : (
              visible.map(renderRow)
            );
          })()}
        </div>
      )}
    </div>
  );
}
